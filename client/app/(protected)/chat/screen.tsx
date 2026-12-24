"use client";

import { useMemo, useCallback, useState } from "react";
import { useStore } from "zustand";
import { connectivityStore } from "@/lib/connectivity";
import { retryChatRecovery } from "@/lib/socket";
import { ConversationList } from "@/features/chat/components/conversation-list";
import { ChatContainer } from "@/features/chat/containers/ChatContainer";
import { NewChatModal } from "@/features/chat/components/new-chat-modal";
import { useConversationStore } from "@/features/chat/store/useConversationStore";
import { useMessageStore } from "@/features/chat/store/useMessageStore";
import { useProfile } from "@/features/profile/hooks/useProfile";
import ChatSkeleton from "@/features/chat/components/chat-skeleton";

import { useChatSocket } from "@/features/chat/hooks/useChatSocket";
import { mapMessages } from "@/features/chat/utils/messageMapper";

export default function ChatPage() {
  const { user } = useProfile();
  const connectivity = useStore(connectivityStore);
  const {
    conversations,
    isLoading,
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

  const handleSendMessage = useCallback((content: string, replyToId?: string) => {
    return sendMessage(content, replyToId);
  }, [sendMessage]);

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
  const deliveryReady = connectivity.browser !== "offline" && connectivity.socket === "connected" && connectivity.recovery === "synchronized" &&
    connectivity.readyEpoch === connectivity.connectionEpoch && connectivity.readyConversation === selectedConversationId && connectivity.canSend;
  const status = connectivity.browser === "offline" ? "Browser is offline" :
    connectivity.recovery === "incomplete" ? "Chat refresh incomplete" :
    connectivity.socket !== "connected" ? "Live connection unavailable" :
    connectivity.recovery !== "synchronized" ? "Refreshing chat" : null;
  const statusBanner = status && <div role="status" className="shrink-0 border-b bg-muted/50 px-3 py-2 text-xs text-muted-foreground flex items-center justify-between gap-3">
    <span>{status}. {connectivity.http === "reachable" ? "Server reachable." : connectivity.http === "unavailable" ? "Server temporarily unavailable." : "Server reachability unknown."} Sending paused.</span>
    {(connectivity.recovery === "incomplete" || connectivity.socket !== "connected") && <button type="button" className="underline shrink-0" onClick={retryChatRecovery}>Retry</button>}
  </div>;

  if (!user && (connectivity.recovery === "incomplete" || connectivity.recovery === "synchronized")) {
    return <div className="grid h-[100dvh] place-content-center gap-3 text-center"><p>Unable to load chat.</p><button type="button" className="underline" onClick={retryChatRecovery}>Retry chat</button></div>;
  }
  if ((isLoading && !conversations.length) || !user) {
    return <ChatSkeleton />;
  }

  // 🔹 Error state
  if (error) {
    return <div>Error: {error} <button type="button" className="underline" onClick={retryChatRecovery}>Retry loading conversations</button></div>;
  }

  return (
    <div className="relative flex h-[100dvh] w-screen overflow-hidden bg-background">
      {/* Sidebar */}
      <aside
        className={[
          "h-full flex flex-col flex-shrink-0",
          "max-md:absolute max-md:inset-0 max-md:z-20 max-md:w-full transition-transform duration-300",
          selectedConversationId ? "max-md:-translate-x-full" : "max-md:translate-x-0",
          "md:relative md:w-80 lg:w-96",
        ].join(" ")}
      >
        {!selectedConversationId && statusBanner}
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
        {selectedConversationId && statusBanner}
        <ChatContainer
          user={selectedUserWithStatus}
          messages={currentMessages}
          onSendMessage={handleSendMessage}
          onTyping={handleTyping}
          onBack={handleBack}
          onDeleteChat={handleDeleteCurrentChat}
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
  );
}
