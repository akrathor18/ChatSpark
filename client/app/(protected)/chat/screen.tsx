"use client";

import { useMemo, useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { connectivityStore } from "@/lib/connectivity";
import { retryChatRecovery } from "@/lib/socket";
import { ConversationList } from "@/features/chat/components/conversation-list";
import { ChatContainer } from "@/features/chat/containers/ChatContainer";
import { NewChatModal, type SearchableUser } from "@/features/chat/components/new-chat-modal";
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
import { captureSession, sessionStore } from "@/lib/session";
import { MessageOutbox } from "@/features/chat/components/message-outbox";
import { enqueueOutboxMessage, outboxStore, startOutbox } from "@/features/chat/services/outbox";
import { createMessageSubmission, type MessageSubmission } from "@/features/chat/utils/messageSubmission";
import styles from "@/features/chat/components/chat-workspace.module.css";

const EMPTY_MESSAGES: never[] = [];

export default function ChatPage({ socketOrigin }: { socketOrigin: string }) {
  const { user } = useProfile();
  const accountId = useStore(sessionStore, state => state.accountId);
  const connectivity = useStore(connectivityStore);
  const snapshot = useStore(offlineSnapshotStore);
  const lastDeliveryTarget = useRef<{ id: string; label: string } | null>(null);
  const pendingSubmission = useRef<MessageSubmission | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const mobileEntry = useRef(false);
  const lastMobileSelection = useRef<string | null>(null);
  const sidebar = useRef<HTMLElement>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const resize = () => {
      const style = workspace.current?.style;
      if (!style) return;
      style.setProperty("--chat-viewport-height", viewport.scale === 1 ? `${viewport.height}px` : "");
      style.setProperty("--chat-viewport-top", viewport.scale === 1 ? `${viewport.offsetTop}px` : "");
    };
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    resize();
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
    };
  }, [user?._id]);
  const workspaceReady = useRef(false);
  const synchronizationFence = useRef(connectivity.recovery !== "synchronized" || connectivity.browser === "offline");
  useEffect(() => {
    return connectivityStore.subscribe((state, previous) => {
      if (state.browser === "offline" || state.connectionEpoch !== previous.connectionEpoch ||
          (state.socket !== "connected" && state.recovery !== "synchronized")) synchronizationFence.current = true;
      if (state.recovery === "synchronized" && previous.recovery !== "synchronized" && state.browser !== "offline") {
        synchronizationFence.current = false;
        workspaceReady.current = true;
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
  } = useConversationStore(useShallow(state => ({
    conversations: state.conversations,
    error: state.error,
    deleteIssues: state.deleteIssues,
    fetchConversations: state.fetchConversations,
    selectedConversationId: state.selectedConversationId,
    setSelectedConversationId: state.setSelectedConversationId,
    selectedConversationUser: state.selectedConversationUser,
    userStatus: state.userStatus,
    deleteChatForUser: state.deleteChatForUser,
    blockedByMe: state.blockedByMe,
    blockedMe: state.blockedMe,
    blockUser: state.blockUser,
    unblockUser: state.unblockUser,
  })));

  const activeMessages = useMessageStore(state =>
    (selectedConversationId ? state.messages[selectedConversationId] : undefined) ?? EMPTY_MESSAGES);
  const deliveryReady = connectivity.browser !== "offline" && connectivity.socket === "connected" && connectivity.recovery === "synchronized" &&
    connectivity.readyEpoch === connectivity.connectionEpoch && connectivity.readyConversation === selectedConversationId && connectivity.canSend;

  const CURRENT_USER_ID = accountId ?? "";
  const historyReady = connectivity.browser !== "offline" && connectivity.socket === "connected" &&
    connectivity.recovery === "synchronized" && connectivity.readyEpoch === connectivity.connectionEpoch &&
    connectivity.readyConversation === selectedConversationId;

  // 🔹 Socket Hook
  const [newMessageTrigger, setNewMessageTrigger] = useState(0);
  const handleNewMessage = useCallback(() => {
    setNewMessageTrigger((prev) => prev + 1);
  }, []);
  const { sendMessage, startTyping } = useChatSocket(socketOrigin, selectedConversationId, accountId ?? undefined, handleNewMessage);

  // 🔹 Transform messages
  const currentMessages = useMemo(() => {
    return mapMessages(activeMessages, CURRENT_USER_ID);
  }, [activeMessages, CURRENT_USER_ID]);

  // 🔹 Handlers
  const handleSelectConversation = useCallback((id: string) => {
    if (window.matchMedia("(max-width: 767px)").matches) {
      if (!mobileEntry.current) {
        window.history.pushState({ chatConversationView: true }, "");
        mobileEntry.current = true;
      }
      lastMobileSelection.current = id;
      requestAnimationFrame(() => workspace.current?.querySelector<HTMLElement>('[aria-label="Back to conversations"]')?.focus({ preventScroll: true }));
    }
    setSelectedConversationId(id);
  }, [setSelectedConversationId]);

  const showList = useCallback(() => {
    setSelectedConversationId(null);
    const id = lastMobileSelection.current;
    if (id) requestAnimationFrame(() =>
      sidebar.current?.querySelector<HTMLElement>(`[data-conversation="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
  }, [setSelectedConversationId]);

  const handleBack = useCallback(() => {
    if (mobileEntry.current) window.history.back();
    else showList();
  }, [showList]);

  useEffect(() => {
    const onBack = (event: PopStateEvent) => {
      const wasInConversation = mobileEntry.current;
      mobileEntry.current = event.state?.chatConversationView === true;
      const last = lastMobileSelection.current;
      if (mobileEntry.current && last && useConversationStore.getState().conversations.some(row => row.conversationId === last)) {
        setSelectedConversationId(last);
      } else if (wasInConversation) showList();
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [setSelectedConversationId, showList]);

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

  const handleNewChat = useCallback((_user: SearchableUser, conversationId: string) => {
    if (conversationId) {
      handleSelectConversation(conversationId);
    }
  }, [handleSelectConversation]);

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
    return conversations.reduce((acc: Record<string, string>, c: any) => {
      if (c.user?._id) {
        acc[c.user._id.toString()] = c.conversationId;
      }
      return acc;
    }, {} as Record<string, string>);
  }, [conversations]);

  const canShowPresence = user?.privacySettings?.showOnlineStatus === true;
  // Merge reactive userStatus into conversations so online dots update in real-time
  const conversationsWithStatus = useMemo(() => {
    return conversations.map((c: any) => ({
      ...c,
      isOnline: canShowPresence && c.user?._id && !blockedByMe.includes(c.user._id.toString()) &&
        !blockedMe.includes(c.user._id.toString()) ? (userStatus[c.user._id.toString()]?.online ?? false) : false,
      isBlocked: c.user?._id ? blockedByMe.includes(c.user._id.toString()) : false,
    }));
  }, [conversations, userStatus, blockedByMe, blockedMe, canShowPresence]);

  // Reactive selected user with real-time online status
  const selectedPresence = userStatus[selectedUserId];
  const selectedUserWithStatus = useMemo(() => {
    if (!selectedConversationUser?.user) return null;
    const showPresence = canShowPresence && !isBlockedByMe && !isBlockedMe;
    
    return {
      ...selectedConversationUser.user,
      isOnline: showPresence && (selectedPresence?.online ?? false),
      lastSeen: showPresence ? (selectedPresence ? selectedPresence.lastSeen : selectedConversationUser.user.lastSeen) : undefined,
    };
  }, [selectedConversationUser, selectedPresence, canShowPresence, isBlockedByMe, isBlockedMe]);

  // 🔹 Loading state
  useEffect(() => {
    if (deliveryReady && selectedConversationId && selectedUserWithStatus?.name) {
      lastDeliveryTarget.current = { id: selectedConversationId, label: selectedUserWithStatus.name };
    }
  }, [deliveryReady, selectedConversationId, selectedUserWithStatus?.name]);
  const connectionFailed = connectivity.socket === "failed";
  const recoveryFailed = connectivity.socket === "connected" && connectivity.recoveryAttempts >= 3 &&
    connectivity.recovery === "incomplete";
  const browserOffline = connectivity.browser === "offline";
  const status = browserOffline ? "Offline" :
    connectionFailed ? "Unable to reconnect" :
    offline ? "Offline" :
    recoveryFailed ? "Unable to synchronize messages" :
    connectivity.socket === "backoff" ? "Retrying connection" :
    connectivity.socket !== "connected" ? (connectivity.lastSocketSuccess ? "Reconnecting" : "Connecting") :
    connectivity.recovery === "synchronized" ? "Connected" : "Synchronizing messages";
  const retry = !browserOffline && (connectionFailed || recoveryFailed);
  const statusBadge = <span
    className="inline-flex items-center gap-1.5 rounded-full border bg-card px-2 py-1 text-[11px] text-foreground/75">
    <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
    <span role="status">{status}</span>
    {retry && <button type="button" className="min-h-8 underline" onClick={retryChatRecovery}>Retry</button>}
  </span>;

  const privateChatPending = offline || snapshot.awaitingRecovery || synchronizationFence.current;
  const recoveryPanel = (() => {
    if (!privateChatPending) return null;
    const rows = offline && canDisplaySnapshot() ? snapshot.messages : null;
    return (
      <main className={`absolute inset-x-3 top-3 z-30 mx-auto max-h-[calc(100%-1.5rem)] max-w-md overflow-y-auto rounded-xl border bg-card px-3 shadow-sm md:left-72 lg:left-80 ${offline ? "space-y-2 pb-3" : ""}`} data-chat-recovery>
        <div className="flex min-h-11 flex-wrap items-center gap-x-4 text-sm">
          <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-sm text-foreground/80">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
            {status}
          </p>
          {snapshot.status === "saved" && <button type="button" className="min-h-11 underline" onClick={discardOfflineSnapshot}>Remove snapshot</button>}
          {retry && <button type="button" className="min-h-11 underline" onClick={retryChatRecovery}>Retry</button>}
          <button type="button" className="min-h-11 underline" onClick={async () => {
            if (await useAuthStore.getState().logout()) window.location.replace("/sign-in");
          }}>Sign out</button>
        </div>
        {offline && <p className="text-xs text-foreground/75">
          {rows ? "Offline snapshots may not reflect remote changes. Sending is paused." : "No offline snapshot is available."}
        </p>}
        {offline && (rows?.length ? (
          <ul className="grid gap-3">
            {rows.map(row => <li key={row.id} className="rounded-md bg-muted p-3">
              <p className="text-xs text-muted-foreground">{row.own ? "You" : "Received"}</p>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row.text}</p>
            </li>)}
          </ul>
        ) : rows && <p>This snapshot has no messages.</p>)}
        <MessageOutbox offlineTarget={offline && lastDeliveryTarget.current?.id === selectedConversationId ? lastDeliveryTarget.current : null} />
      </main>
    );
  })();

  const snapshotStatus = snapshot.status;
  const snapshotAction = useMemo(() => selectedConversationId && connectivity.recovery === "synchronized" &&
    connectivity.readyConversation === selectedConversationId ? {
      label: snapshotStatus === "saved" ? "Remove offline snapshot" : "Save this chat for offline viewing",
      disabled: snapshotStatus === "saving",
      run: () => {
        if (snapshotStatus === "saved") { discardOfflineSnapshot(); return; }
        let stillSelected = true;
        const unsubscribe = useConversationStore.subscribe(state => {
          if (state.selectedConversationId !== selectedConversationId) stillSelected = false;
        });
        void saveOfflineSnapshot(selectedConversationId, () => stillSelected,
          id => isObservedHidden(selectedConversationId, id)).finally(unsubscribe);
      },
    } : undefined, [selectedConversationId, connectivity.recovery, connectivity.readyConversation, snapshotStatus]);

  if (privateChatPending && !workspaceReady.current) {
    return <div ref={workspace} className={`${styles.workspace} overflow-hidden bg-background`}>
      <div className="relative h-full"><ChatSkeleton />{recoveryPanel}</div>
    </div>;
  }

  return (
    <div ref={workspace} className={`${styles.workspace} w-full overflow-hidden bg-background`}>
      <div className="relative h-full">
      {recoveryPanel}
      <PrivatePortal.Provider value={privateChatPending}>
      <div inert={privateChatPending} aria-hidden={privateChatPending || undefined}
        data-chat-masked={privateChatPending ? "" : undefined} className="relative flex h-full w-full">
      {/* Sidebar */}
      <aside
        ref={sidebar}
        aria-label="Conversation list"
        className={[
          "flex h-full min-w-0 shrink-0 flex-col bg-sidebar pb-[env(safe-area-inset-bottom)]",
          "max-md:absolute max-md:inset-0 max-md:w-full",
          selectedConversationId ? "max-md:invisible" : "",
          "md:relative md:w-72 md:border-r md:border-sidebar-border lg:w-80",
        ].join(" ")}
      >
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
            user={user ?? { name: "Account" }}
            status={statusBadge}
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
          "flex h-full min-w-0 flex-1 flex-col",
          "max-md:absolute max-md:inset-0",
          selectedConversationId ? "" : "max-md:invisible",
        ].join(" ")}
      >
        {!privateChatPending && status !== "Connected" && <div className="px-3 py-1 md:hidden">{statusBadge}</div>}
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
          historyReady={historyReady}
          deliveryNotice={connectivity.recovery === "synchronized" && connectivity.readyConversation === selectedConversationId && !connectivity.canSend ? "Sending is unavailable for this conversation." : "Sending is paused until chat is synchronized."}
        />
      </main>
      </div>
      </PrivatePortal.Provider>
      </div>
    </div>
  );
}
