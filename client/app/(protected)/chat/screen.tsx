"use client";

import { useMemo, useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { connectivityStore } from "@/lib/connectivity";
import { retryChatRecovery } from "@/lib/socket";
import { ConversationList } from "@/features/chat/components/conversation-list";
import { ChatContainer } from "@/features/chat/containers/ChatContainer";
import { NewChatModal } from "@/features/chat/components/new-chat-modal";
import { useConversationStore } from "@/features/chat/store/useConversationStore";
import { isObservedHidden, useMessageStore } from "@/features/chat/store/useMessageStore";
import { useProfile } from "@/features/profile/hooks/useProfile";
import ChatSkeleton from "@/features/chat/components/chat-skeleton";
import { PrivatePortal } from "@/components/ui/private-portal";

import { useChatSocket } from "@/features/chat/hooks/useChatSocket";
import { mapMessages } from "@/features/chat/utils/messageMapper";
import { canDisplaySnapshot, discardOfflineSnapshot, offlineSnapshotStore, openOfflineSnapshot,
  saveOfflineSnapshot, snapshotOffline } from "@/features/chat/services/offlineSnapshot";
import { useAuthStore } from "@/store/useAuthStore";
import { captureSession } from "@/lib/session";
import { MessageOutbox } from "@/features/chat/components/message-outbox";
import { enqueueOutboxMessage, outboxStore, startOutbox } from "@/features/chat/services/outbox";
import { createMessageSubmission, type MessageSubmission } from "@/features/chat/utils/messageSubmission";

export default function ChatPage() {
  const { user } = useProfile();
  const connectivity = useStore(connectivityStore);
  const snapshot = useStore(offlineSnapshotStore);
  const lastDeliveryTarget = useRef<{ id: string; label: string } | null>(null);
  const pendingSubmission = useRef<MessageSubmission | null>(null);
  const synchronizationFence = useRef(connectivity.recovery !== "synchronized" || connectivity.browser === "offline");
  useEffect(() => {
    return connectivityStore.subscribe((state, previous) => {
      if (state.browser === "offline" || state.connectionEpoch !== previous.connectionEpoch ||
          (state.socket !== "connected" && state.recovery !== "synchronized")) synchronizationFence.current = true;
      if (state.recovery === "synchronized" && previous.recovery !== "synchronized" && state.browser !== "offline") {
        synchronizationFence.current = false;
      }
    });
  }, []);
  useEffect(() => {
    const scope = captureSession();
    if (scope) return startOutbox(scope);
  }, []);
  const offline = snapshotOffline();
  useEffect(() => {
    if (offline && snapshot.status === "saved") void openOfflineSnapshot();
  }, [offline, snapshot.status]);
  const {
    conversations,
    error,
    deleteIssues,
    fetchConversations,
    selectedConversationId,
    setSelectedConversationId,
    selectedConversationUser,
    userStatus,
    deleteChatForUser,
    blockedByMe,
    blockedMe,
    blockUser,
    unblockUser,
  } = useConversationStore();

  const { messages } = useMessageStore();
  const deliveryReady = connectivity.browser !== "offline" && connectivity.socket === "connected" && connectivity.recovery === "synchronized" &&
    connectivity.readyEpoch === connectivity.connectionEpoch && connectivity.readyConversation === selectedConversationId && connectivity.canSend;

  const CURRENT_USER_ID = user?._id || "";

  // 🔹 Socket Hook
  const [newMessageTrigger, setNewMessageTrigger] = useState(0);
  const handleNewMessage = useCallback(() => {
    setNewMessageTrigger((prev) => prev + 1);
  }, []);
  const { sendMessage, startTyping } = useChatSocket(selectedConversationId, user?._id, handleNewMessage);

  // 🔹 Transform messages
  const currentMessages = useMemo(() => {
    return mapMessages(messages, selectedConversationId, CURRENT_USER_ID);
  }, [messages, selectedConversationId, CURRENT_USER_ID]);

  // 🔹 Handlers
  const handleSelectConversation = useCallback((id: string) => {
    setSelectedConversationId(id);
  }, [setSelectedConversationId]);

  const handleBack = useCallback(() => {
    setSelectedConversationId(null);
  }, [setSelectedConversationId]);

  const handleSendMessage = useCallback(async (content: string, replyToId?: string) => {
    // Keep the synchronized live socket's optimistic reconciliation path unchanged.
    if (deliveryReady || !outboxStore.getState().ready) return sendMessage(content, replyToId);
    if (!selectedConversationId) return false;
    const id = selectedConversationId;
    const previous = pendingSubmission.current;
    const submission = previous?.conversationId === id && previous.content === content && previous.replyTo === replyToId
      ? previous : createMessageSubmission(id, content, replyToId);
    pendingSubmission.current = submission;
    const accepted = await enqueueOutboxMessage(submission, () =>
      useConversationStore.getState().selectedConversationId === id);
    if (accepted) pendingSubmission.current = null;
    return accepted;
  }, [deliveryReady, sendMessage, selectedConversationId]);

  const handleTyping = useCallback(() => {
    startTyping();
  }, [startTyping]);

  const handleDeleteChat = useCallback((conversationId: string) => {
    deleteChatForUser(conversationId);
  }, [deleteChatForUser]);

  const handleDeleteCurrentChat = useCallback(() => {
    if (selectedConversationId) {
      deleteChatForUser(selectedConversationId);
    }
  }, [selectedConversationId, deleteChatForUser]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handleNewChat = useCallback((user: any, conversationId: string) => {
    if (conversationId) {
      setSelectedConversationId(conversationId);
    }
  }, [setSelectedConversationId]);

  // 🔹 Block handlers
  const selectedUserId = useMemo(() => {
    return selectedConversationUser?.user?.id?.toString() || "";
  }, [selectedConversationUser]);

  const isBlockedByMe = useMemo(() => {
    return selectedUserId ? blockedByMe.includes(selectedUserId) : false;
  }, [selectedUserId, blockedByMe]);

  const isBlockedMe = useMemo(() => {
    return selectedUserId ? blockedMe.includes(selectedUserId) : false;
  }, [selectedUserId, blockedMe]);

  const handleBlockUser = useCallback(() => {
    if (selectedUserId) {
      blockUser(selectedUserId);
    }
  }, [selectedUserId, blockUser]);

  const handleUnblockUser = useCallback(() => {
    if (selectedUserId) {
      unblockUser(selectedUserId);
    }
  }, [selectedUserId, unblockUser]);

  const existingConversationMap = useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return conversations.reduce((acc: Record<string, string>, c: any) => {
      if (c.user?._id) {
        acc[c.user._id.toString()] = c.conversationId;
      }
      return acc;
    }, {} as Record<string, string>);
  }, [conversations]);

  // Merge reactive userStatus into conversations so online dots update in real-time
  const conversationsWithStatus = useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return conversations.map((c: any) => ({
      ...c,
      isOnline: c.user?._id ? (userStatus[c.user._id.toString()]?.online ?? false) : false,
      isBlocked: c.user?._id ? blockedByMe.includes(c.user._id.toString()) : false,
    }));
  }, [conversations, userStatus, blockedByMe]);

  // Reactive selected user with real-time online status
  const selectedUserWithStatus = useMemo(() => {
    if (!selectedConversationUser?.user) return null;
    const userId = selectedConversationUser.user.id.toString();
    const status = userStatus[userId];
    
    return {
      ...selectedConversationUser.user,
      isOnline: status?.online ?? false,
      lastSeen: status ? status.lastSeen : selectedConversationUser.user.lastSeen,
    };
  }, [selectedConversationUser, userStatus]);

  // 🔹 Loading state
  useEffect(() => {
    if (deliveryReady && selectedConversationId && selectedUserWithStatus?.name) {
      lastDeliveryTarget.current = { id: selectedConversationId, label: selectedUserWithStatus.name };
    }
  }, [deliveryReady, selectedConversationId, selectedUserWithStatus?.name]);
  const status = connectivity.browser === "offline" ? "Browser is offline" :
    connectivity.recovery === "incomplete" ? "Couldn’t refresh chat" :
    connectivity.socket !== "connected" ? "Reconnecting" :
    connectivity.recovery !== "synchronized" ? "Refreshing chat" : null;
  const statusBanner = status && <div role="status" className="shrink-0 border-b bg-muted/50 px-3 py-2 text-xs text-muted-foreground flex items-center justify-between gap-3">
    <span>{status}</span>
    {(connectivity.recovery === "incomplete" || connectivity.socket !== "connected") && <button type="button" className="underline shrink-0" onClick={retryChatRecovery}>Retry</button>}
  </div>;

  const privateChatPending = offline || snapshot.awaitingRecovery || synchronizationFence.current;
  const recoveryPanel = (() => {
    if (!privateChatPending) return null;
    const rows = offline && canDisplaySnapshot() ? snapshot.messages : null;
    return (
      <div className="absolute inset-0 z-30 bg-background" data-chat-recovery>
        <div aria-hidden="true" className="pointer-events-none absolute inset-0"><ChatSkeleton /></div>
        <main className="absolute inset-x-4 top-4 mx-auto flex max-h-[calc(100%-2rem)] max-w-lg flex-col gap-3 overflow-y-auto rounded-lg border bg-background p-4 shadow-sm md:left-80 lg:left-96">
        {offline && <h1 className="text-lg font-semibold">Offline snapshot</h1>}
        <p role="status" className="text-sm text-muted-foreground">
          {offline
            ? "Offline snapshots may not reflect remote changes. Sending is paused."
            : connectivity.recoveryError ?? "Checking conversation access and refreshing messages before showing chat."}
        </p>
        <div className="flex gap-4 text-sm">
          {snapshot.status === "saved" && <button type="button" className="underline" onClick={discardOfflineSnapshot}>Remove snapshot</button>}
          {!offline && <button type="button" className="underline" onClick={retryChatRecovery}>Retry chat</button>}
          <button type="button" className="underline" onClick={async () => {
            if (await useAuthStore.getState().logout()) window.location.replace("/sign-in");
          }}>Sign out</button>
        </div>
        {offline && (rows?.length ? (
          <ul className="grid gap-3">
            {rows.map(row => <li key={row.id} className="rounded-md bg-muted p-3">
              <p className="text-xs text-muted-foreground">{row.own ? "You" : "Received"}</p>
              <p className="whitespace-pre-wrap break-words">{row.text}</p>
            </li>)}
          </ul>
        ) : <p>{rows ? "This snapshot has no messages." : "No authorized snapshot is available."}</p>)}
        <MessageOutbox offlineTarget={offline && lastDeliveryTarget.current?.id === selectedConversationId ? lastDeliveryTarget.current : null} />
        </main>
      </div>
    );
  })();

  if (!user && !privateChatPending && connectivity.recovery === "synchronized") {
    return <div className="grid h-[100dvh] place-content-center gap-3 text-center"><p>Unable to load chat.</p><button type="button" className="underline" onClick={retryChatRecovery}>Retry chat</button></div>;
  }
  if (!user) {
    return recoveryPanel ?? <ChatSkeleton />;
  }

  const snapshotAction = selectedConversationId && connectivity.recovery === "synchronized" &&
    connectivity.readyConversation === selectedConversationId ? {
      label: snapshot.status === "saved" ? "Remove offline snapshot" : "Save this chat for offline viewing",
      disabled: snapshot.status === "saving",
      run: () => {
        if (snapshot.status === "saved") { discardOfflineSnapshot(); return; }
        let stillSelected = true;
        const unsubscribe = useConversationStore.subscribe(state => {
          if (state.selectedConversationId !== selectedConversationId) stillSelected = false;
        });
        void saveOfflineSnapshot(selectedConversationId, () => stillSelected,
          id => isObservedHidden(selectedConversationId, id)).finally(unsubscribe);
      },
    } : undefined;

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-background">
      {recoveryPanel}
      <PrivatePortal.Provider value={privateChatPending}>
      <div inert={privateChatPending} aria-hidden={privateChatPending || undefined}
        data-chat-masked={privateChatPending ? "" : undefined} className="relative flex h-full w-full">
      {/* Sidebar */}
      <aside
        className={[
          "h-full flex flex-col flex-shrink-0",
          "max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full transition-transform duration-300",
          selectedConversationId ? "max-md:-translate-x-full" : "max-md:translate-x-0",
          "md:relative md:w-80 lg:w-96",
        ].join(" ")}
      >
        {!privateChatPending && !selectedConversationId && statusBanner}
        {!selectedConversationId && !conversations.length && error && (
          <div role="alert" className="border-b p-3 text-sm">Couldn’t load conversations.{" "}
            <button type="button" className="underline" onClick={retryChatRecovery}>Retry</button>
          </div>
        )}
        {Object.keys(deleteIssues).length > 0 && (
          <div role="alert" className="max-h-40 overflow-y-auto border-b p-3 text-sm">
            {Object.entries(deleteIssues).map(([id, issue]) => <p key={id}>{issue}</p>)}
            <button type="button" className="underline" onClick={() => void fetchConversations().catch(() => {})}>Refresh conversations</button>
          </div>
        )}
        <div className="min-h-0 flex-1">
          <ConversationList
            conversations={conversationsWithStatus}
            selectedId={selectedConversationId}
            onSelect={handleSelectConversation}
            onDelete={handleDeleteChat}
            user={user}
            newChatButton={
              <NewChatModal
                existingConversationMap={existingConversationMap}
                onSelectUser={handleNewChat}
              />
            }
          />
        </div>
      </aside>

      {/* Chat Window */}
      <main
        className={[
          "flex flex-col flex-1 min-w-0 h-full",
          "max-md:absolute max-md:inset-0 max-md:z-20 transition-transform duration-300",
          selectedConversationId ? "max-md:translate-x-0" : "max-md:translate-x-full",
        ].join(" ")}
      >
        {!privateChatPending && selectedConversationId && statusBanner}
        <MessageOutbox />
        {snapshot.status === "saving" && <p role="status" className="px-3 py-1 text-xs">Saving snapshot…</p>}
        {snapshot.status === "failed" && <p role="status" className="px-3 py-1 text-xs">Couldn’t save this chat for offline viewing. Try again from the conversation menu.</p>}
        <ChatContainer
          user={selectedUserWithStatus}
          messages={currentMessages}
          onSendMessage={handleSendMessage}
          onTyping={handleTyping}
          onBack={handleBack}
          onDeleteChat={handleDeleteCurrentChat}
          offlineSnapshotAction={snapshotAction}
          isBlockedByMe={isBlockedByMe}
          isBlockedMe={isBlockedMe}
          onBlockUser={handleBlockUser}
          onUnblockUser={handleUnblockUser}
          newMessageTrigger={newMessageTrigger}
          deliveryReady={deliveryReady}
          deliveryNotice={connectivity.recovery === "synchronized" && connectivity.readyConversation === selectedConversationId && !connectivity.canSend ? "Sending is unavailable for this conversation." : "Sending is paused until chat is synchronized."}
        />
      </main>
      </div>
      </PrivatePortal.Provider>
    </div>
  );
}
