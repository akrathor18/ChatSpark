import { captureSession, isCurrentSession, sessionTimeout } from "@/lib/session";
import { useEffect, useMemo, useRef } from "react";
import { emitSocket, getSocket, startSocket } from "@/lib/socket";
import { getMessageInfo } from "@/features/chat/services/message.service";
import { useMessageStore, withdrawalEvictionRevision } from "@/features/chat/store/useMessageStore";
import { useConversationStore } from "@/features/chat/store/useConversationStore";
import { useProfileStore } from "@/features/profile/store/useProfileStore";
import { showNotification } from "@/lib/notification";

export const useChatSocket = (
  conversationId: string | null,
  userId?: string,
  onNewMessage?: () => void,
) => {
  const scope = useMemo(captureSession, []);
  const socket = getSocket(scope);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const joined = useRef<string | null>(null);

  useEffect(() => {
    if (!socket || !isCurrentSession(scope)) return;
    const onConnect = () => {
      if (!isCurrentSession(scope)) return;

      const selected = useConversationStore.getState().selectedConversationId;
      if (selected && emitSocket(socket, scope, "join_conversation", selected)) {
        joined.current = selected;
        emitSocket(socket, scope, "mark_read", { conversationId: selected });
      }
    };

    let listening = true;
    const onReceiveMessage = async (message: any) => {
      if (!isCurrentSession(scope)) return;
      const convId = message.conversationId?.toString();
      const revision = withdrawalEvictionRevision();
      if (revision) {
        const connection = socket.id;
        try {
          const canonical = await getMessageInfo(message._id);
          if (!listening || !isCurrentSession(scope) || !socket.connected || socket.id !== connection ||
              withdrawalEvictionRevision() !== revision || canonical?._id !== message._id ||
              canonical.conversationId !== convId) return;
          message = { ...canonical, tempId: message.tempId };
        } catch { return; }
      }
      const sendId = (message.senderId?._id ?? message.senderId)?.toString();
      const currentUserId = userId?.toString();

      // Ensure message IDs are clean strings before store update
      const cleanMessage = {
        ...message,
        conversationId: convId,
        senderId: sendId,
      };

      useMessageStore.getState().addMessage(cleanMessage);
      const stored = useMessageStore.getState().messages[convId]?.find(row => row._id === message._id);
      useConversationStore.getState().updateConversationFromMessage(stored ?? cleanMessage);

      // Notify the container to scroll when a message arrives for the active chat
      const selectedId = useConversationStore.getState().selectedConversationId;
      if (selectedId === convId) {
        onNewMessage?.();
      }

      if (conversationId?.toString() === convId && currentUserId !== sendId) {
        emitSocket(socket, scope, "mark_read", { conversationId: convId });
      }

      // ── Notification Logic ──
      if (currentUserId !== sendId) {
        // Tab is considered active if it is visible to the user
        const isTabVisible = typeof document !== "undefined" && document.visibilityState === "visible";
        
        // Show notification if the tab is hidden OR they are looking at a different chat
        if (!isTabVisible || selectedId !== convId) {
          const userProfile = useProfileStore.getState().user;
          // default to true if setting is not explicitly false
          const allowNotif = userProfile?.notificationSettings?.notifications !== false; 
          
          if (allowNotif && !stored?.isUnsent) {
            // Find sender's name from conversations list
            const conv = useConversationStore.getState().conversations.find((c: any) => c.conversationId?.toString() === convId);
            const senderName = conv?.user?.name || "New Message";
            
            showNotification({
              title: senderName,
              body: cleanMessage.content || "Sent an attachment",
              onClick: () => {
                if (isCurrentSession(scope)) useConversationStore.getState().setSelectedConversationId(convId);
              }
            });
          }
        }
      }
    };

    const onMessagesRead = (data: any) => {
      if (!isCurrentSession(scope)) return;
      const { conversationId: convId, messageIds } = data;
      messageIds.forEach((id: string) => {
        useMessageStore.getState().updateMessage(convId, id, { status: "read" });
      });
    };

    const onMessageFailed = (data: any) => {
      if (!isCurrentSession(scope)) return;
      updatePending(data.tempId, "unknown");
    };

    const onRateLimited = (data: { event: string; tempId?: string }) => {
      if (isCurrentSession(scope) && data.event === "send_message" && data.tempId) updatePending(data.tempId, "failed");
    };

    const onUserOnline = ({ userId }: any) => {
      if (!isCurrentSession(scope)) return;
      useConversationStore.getState().setUserOnline(userId, true);
    };

    const onUserOffline = ({ userId, lastSeen }: any) => {
      if (!isCurrentSession(scope)) return;
      useConversationStore.getState().setUserOnline(userId, false, lastSeen);
    };

    const onOnlineUsers = (users: string[]) => {
      if (!isCurrentSession(scope)) return;
      useConversationStore.getState().resetOnlineUsers();
      users.forEach((id) => {
        useConversationStore.getState().setUserOnline(id, true);
      });
    };

    const onDisconnect = () => {
      if (!isCurrentSession(scope)) return;
      joined.current = null;
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
      useConversationStore.getState().resetOnlineUsers();
      useConversationStore.getState().resetTyping();
      for (const messages of Object.values(useMessageStore.getState().messages)) {
        for (const message of messages) {
          if (message.tempId && message.status === "sending") updatePending(message.tempId, "unknown");
        }
      }
    };

    const onTyping = ({ conversationId: convId, userId: uid }: any) => {
      if (!isCurrentSession(scope)) return;
      useConversationStore.getState().setTyping(convId, uid, true);
    };

    const onStopTyping = ({ conversationId: convId, userId: uid }: any) => {
      if (!isCurrentSession(scope)) return;
      useConversationStore.getState().setTyping(convId, uid, false);
    };

    const onChatRestored = ({ conversationId: convId }: any) => {
      if (!isCurrentSession(scope)) return;
      // Re-fetch conversations so the restored chat appears in sidebar
      useConversationStore.getState().fetchConversations();
    };

    const onUserBlocked = ({ blockerId, targetId }: any) => {
      if (!isCurrentSession(scope)) return;
      const currentUserId = userId?.toString();
      if (blockerId === currentUserId) {
        // I blocked someone
        useConversationStore.getState().addBlockedByMe(targetId);
      } else if (targetId === currentUserId) {
        // Someone blocked me
        useConversationStore.getState().addBlockedMe(blockerId);
      }
    };

    const onUserUnblocked = ({ blockerId, targetId }: any) => {
      if (!isCurrentSession(scope)) return;
      const currentUserId = userId?.toString();
      if (blockerId === currentUserId) {
        // I unblocked someone
        useConversationStore.getState().removeBlockedByMe(targetId);
      } else if (targetId === currentUserId) {
        // Someone unblocked me
        useConversationStore.getState().removeBlockedMe(blockerId);
      }
    };

    const onMessageBlocked = (data: any) => {
      if (!isCurrentSession(scope)) return;
      const { conversationId: convId, tempId } = data;
      if (convId) updatePending(tempId, "failed");
    };

    const onMessageUnsent = (data: any) => {
      if (!isCurrentSession(scope)) return;
      const { conversationId: convId, messageId } = data;
      if (convId && messageId) {
        useMessageStore.getState().markAsUnsent(convId, messageId);
      }
    };

    const onMessageEdited = ({ message }: any) => {
      if (!isCurrentSession(scope)) return;
      const convId = message?.conversationId?.toString();
      const msgId = message?._id?.toString();
      if (!convId || !msgId) return;

      // updateMessage is idempotent — safe even if sender already updated via API response
      useMessageStore.getState().updateMessage(convId, msgId, {
        content: message.content,
        isEdited: message.isEdited,
        editedAt: message.editedAt,
      });
    };

    // REGISTER EVENTS
    socket.on("connect", onConnect);
    socket.on("receive_message", onReceiveMessage);
    socket.on("messages_read", onMessagesRead);
    socket.on("message_failed", onMessageFailed);
    socket.on("rate_limited", onRateLimited);

    socket.on("user_online", onUserOnline);
    socket.on("user_offline", onUserOffline);
    socket.on("online_users", onOnlineUsers);
    socket.on("disconnect", onDisconnect);
    socket.on("typing", onTyping);
    socket.on("stop_typing", onStopTyping);
    socket.on("chatRestored", onChatRestored);
    socket.on("user_blocked", onUserBlocked);
    socket.on("user_unblocked", onUserUnblocked);
    socket.on("message_blocked", onMessageBlocked);
    socket.on("message_unsent", onMessageUnsent);
    socket.on("message_edited", onMessageEdited);

    startSocket(socket);

    const stopTimer = () => {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
    };
    scope?.signal.addEventListener("abort", stopTimer, { once: true });
    return () => {
      scope?.signal.removeEventListener("abort", stopTimer);
      stopTimer();
      listening = false;
      socket.off("connect", onConnect);
      socket.off("receive_message", onReceiveMessage);
      socket.off("messages_read", onMessagesRead);
      socket.off("message_failed", onMessageFailed);
      socket.off("rate_limited", onRateLimited);

      socket.off("user_online", onUserOnline);
      socket.off("user_offline", onUserOffline);
      socket.off("online_users", onOnlineUsers);
      socket.off("disconnect", onDisconnect);

      socket.off("typing", onTyping);
      socket.off("stop_typing", onStopTyping);
      socket.off("chatRestored", onChatRestored);
      socket.off("user_blocked", onUserBlocked);
      socket.off("user_unblocked", onUserUnblocked);
      socket.off("message_blocked", onMessageBlocked);
      socket.off("message_unsent", onMessageUnsent);
      socket.off("message_edited", onMessageEdited);
    };

  }, [conversationId, userId, socket, scope, onNewMessage]);

  useEffect(() => {
    if (conversationId && joined.current !== conversationId && emitSocket(socket, scope, "join_conversation", conversationId)) {
      joined.current = conversationId;
      emitSocket(socket, scope, "mark_read", { conversationId });
    }
  }, [conversationId, socket, scope]);

  const sendMessage = (content: string, replyToId?: string) => {
    if (!socket || !isCurrentSession(scope) || !conversationId || !userId) return false;

    // Stop typing immediately when sending
    stopTyping();

    const tempId = `optimistic_${crypto.randomUUID()}`;
    const convId = conversationId.toString();
    const currentUserId = userId.toString();

    // Build a populated replyTo for immediate display (no page-refresh needed).
    // useConversationStore.getState() is an imperative Zustand call — safe outside render.
    const replyingTo = useConversationStore.getState().replyingTo;
    const optimisticReplyTo = replyToId
      ? replyingTo
        ? {
            id:         replyingTo.id ?? replyToId,
            content:    replyingTo.isUnsent ? "" : (replyingTo.content ?? ""),
            senderName: replyingTo.isSent ? "You" : undefined,
            isUnsent:   replyingTo.isUnsent ?? false,
          }
        : { id: replyToId, content: "", senderName: undefined, isUnsent: false }
      : undefined;

    const optimisticMessage = {
      tempId,
      conversationId: convId,
      senderId: currentUserId,
      content,
      status: "sending",
      createdAt: new Date().toISOString(),
      ...(optimisticReplyTo ? { replyTo: optimisticReplyTo } : {}),
    };

    if (!emitSocket(socket, scope, "send_message", {
      conversationId: convId,
      content,
      tempId,
      ...(replyToId ? { replyTo: replyToId } : {}),
    })) return false;
    useMessageStore.getState().addMessage(optimisticMessage);
    useConversationStore.getState().updateConversationFromMessage(optimisticMessage);
    sessionTimeout(scope, () => updatePending(tempId, "unknown"), 15_000);
    return true;
  };

  const startTyping = () => {
    if (!socket || !isCurrentSession(scope) || !conversationId) return;

    // Emit "typing" only at the start of each debounce window.
    // If no timeout is pending, this is the first keystroke of a new burst.
    if (!typingTimeoutRef.current) {
      if (!emitSocket(socket, scope, "typing", { conversationId })) return;
    } else {
      clearTimeout(typingTimeoutRef.current);
    }

    typingTimeoutRef.current = setTimeout(() => {
      stopTyping();
    }, 3000);
  };

  const stopTyping = () => {
    if (!socket || !isCurrentSession(scope) || !conversationId) return;

    if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
        emitSocket(socket, scope, "stop_typing", { conversationId });
    }
  };

  return { sendMessage, startTyping };
};

function updatePending(tempId: string, status: "unknown" | "failed") {
  const store = useMessageStore.getState();
  for (const [id, messages] of Object.entries(store.messages)) {
    const pending = messages.find(message => message.tempId === tempId && !message._id &&
      (message.status === "sending" || message.status === "unknown"));
    if (pending) {
      store.updateMessage(id, tempId, { status });
      return;
    }
  }
}
