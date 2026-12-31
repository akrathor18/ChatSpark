import { captureSession, isCurrentSession, sessionTimeout } from "@/lib/session";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { attachChatRecovery, canDeliver, emitSocket, getSocket, invalidateChatRecovery, startSocket } from "@/lib/socket";
import { getMessageInfo } from "@/features/chat/services/message.service";
import { useMessageStore, withdrawalEvictionRevision } from "@/features/chat/store/useMessageStore";
import { useConversationStore } from "@/features/chat/store/useConversationStore";
import { useProfileStore } from "@/features/profile/store/useProfileStore";
import { showNotification } from "@/lib/notification";
import { createMessageSubmission, type MessageSubmission } from "@/features/chat/utils/messageSubmission";
import { invalidateOfflineSnapshot } from "../services/offlineSnapshot";

export const useChatSocket = (
  socketOrigin: string,
  conversationId: string | null,
  userId?: string,
  onNewMessage?: () => void,
) => {
  const scope = useMemo(captureSession, []);
  const socket = getSocket(scope, socketOrigin);
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const undispatched = useRef<MessageSubmission | null>(null);

  useEffect(() => {
    if (!socket || !isCurrentSession(scope)) return;
    let listening = true;
    const consumeMessage = async (message: any, confirmationOnly: boolean) => {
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
      const currentUserId = scope?.accountId;

      // Ensure message IDs are clean strings before store update
      const cleanMessage = {
        ...message,
        conversationId: convId,
        senderId: sendId,
      };

      if (confirmationOnly) {
        if (sendId === currentUserId && useMessageStore.getState().addMessage(cleanMessage, true)) {
          invalidateChatRecovery();
        }
        return;
      }
      const duplicate = useMessageStore.getState().messages[convId]?.some(row => row._id === message._id);
      useMessageStore.getState().addMessage(cleanMessage);
      const stored = useMessageStore.getState().messages[convId]?.find(row => row._id === message._id);
      if (duplicate || !stored) return;
      const knownConversation = useConversationStore.getState().conversations.some(row => row.conversationId === convId);
      useConversationStore.getState().updateConversationFromMessage(stored, true);
      if (!knownConversation) invalidateChatRecovery();

      // Notify the container to scroll when a message arrives for the active chat
      const selectedId = useConversationStore.getState().selectedConversationId;
      if (selectedId === convId) {
        onNewMessage?.();
      }

      if (selectedId === convId && currentUserId !== sendId && canDeliver(socket, scope, convId)) {
        void useConversationStore.getState().markAsRead(convId);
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
    const onReceiveMessage = (message: any) => void consumeMessage(message, false);
    const onMessageConfirmed = (message: any) => void consumeMessage(message, true);

    const onMessagesRead = (data: any) => {
      if (!isCurrentSession(scope)) return;
      const { conversationId, messageIds } = data ?? {};
      if (typeof conversationId !== "string" || !Array.isArray(messageIds)) return;
      useMessageStore.getState().markMessagesRead(conversationId, messageIds);
    };

    const onMessageFailed = (data: { tempId?: string; code?: string }) => {
      if (!isCurrentSession(scope)) return;
      switch (data.code) {
        case "MESSAGE_INDEX_UNAVAILABLE":
          updatePending(data.tempId, "failed", "Message service needs maintenance. Contact support before retrying.", data.code);
          break;
        case "MESSAGE_ID_CONFLICT":
        case "MESSAGE_REJECTED":
          updatePending(data.tempId, "failed", "Send rejected. Refresh the conversation and check access or the reply before trying again.", data.code);
          break;
        default:
          if (data.tempId) reconcileUnconfirmed(data.tempId, data.code);
      }
    };

    const onRateLimited = (data: { event: string; tempId?: string }) => {
      if (isCurrentSession(scope) && data.event === "send_message") {
        updatePending(data.tempId, "failed", "Too many messages. Wait a few seconds before trying again.", "RATE_LIMITED");
      }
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
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
      useConversationStore.getState().resetOnlineUsers();
      useConversationStore.getState().resetTyping();
      for (const messages of Object.values(useMessageStore.getState().messages)) {
        for (const message of messages) {
          if (message.tempId && message.status === "sending") {
            updatePending(message.tempId, "unknown", "Connection lost during send. Check the conversation after reconnecting.", "SOCKET_DISCONNECTED");
          }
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

    const onChatRestored = () => {
      if (!isCurrentSession(scope)) return;
      // Re-fetch conversations so the restored chat appears in sidebar
      invalidateChatRecovery();
    };

    const onUserBlocked = ({ blockerId, targetId }: any) => {
      if (!isCurrentSession(scope)) return;
      const currentUserId = scope?.accountId;
      if (blockerId === currentUserId) {
        invalidateOfflineSnapshot();
        // I blocked someone
        useConversationStore.getState().addBlockedByMe(targetId);
      } else if (targetId === currentUserId) {
        invalidateOfflineSnapshot();
        // Someone blocked me
        useConversationStore.getState().addBlockedMe(blockerId);
      }
    };

    const onUserUnblocked = ({ blockerId, targetId }: any) => {
      if (!isCurrentSession(scope)) return;
      const currentUserId = scope?.accountId;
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
      if (convId) updatePending(tempId, "failed", "Sending is blocked in this conversation.", "MESSAGE_BLOCKED");
    };

    const onMessageUnsent = (data: any) => {
      if (!isCurrentSession(scope)) return;
      const { conversationId: convId, messageId } = data;
      if (convId && messageId) {
        useMessageStore.getState().markAsUnsent(convId, messageId, scope);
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
      invalidateChatRecovery();
    };

    // REGISTER EVENTS
    socket.on("receive_message", onReceiveMessage);
    socket.on("message_confirmed", onMessageConfirmed);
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

    const detachRecovery = attachChatRecovery(socket);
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
      detachRecovery();
      socket.off("receive_message", onReceiveMessage);
      socket.off("message_confirmed", onMessageConfirmed);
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

  }, [socket, scope, onNewMessage]);

  const stopTyping = useCallback(() => {
    if (!socket || !isCurrentSession(scope) || !conversationId) return;

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = null;
      emitSocket(socket, scope, "stop_typing", { conversationId });
    }
  }, [socket, scope, conversationId]);

  const sendMessage = useCallback((content: string, replyToId?: string) => {
    if (!socket || !isCurrentSession(scope) || !conversationId || !userId) return false;

    const convId = conversationId.toString();
    const currentUserId = userId.toString();
    const { selectedConversationId, replyingTo } = useConversationStore.getState();
    if (selectedConversationId !== convId || !canDeliver(socket, scope, convId)) return false;
    const reply = replyToId && useMessageStore.getState().messages[convId]?.find(row => row._id === replyToId);
    if (replyToId && (replyingTo?.conversationId !== convId || replyingTo.messageId !== replyToId || !reply || reply.isUnsent)) return false;
    const optimisticReplyTo = reply ? {
      id: replyToId, content: reply.content ?? "", senderName: String(reply.senderId?._id ?? reply.senderId) === currentUserId ? "You" : undefined,
      isUnsent: false,
    } : undefined;

    stopTyping();
    const previous = undispatched.current;
    const submission = previous?.conversationId === convId && previous.content === content && previous.replyTo === replyToId
      ? previous : createMessageSubmission(convId, content, replyToId);
    undispatched.current = submission;
    const tempId = `optimistic_${submission.clientMessageId}`;

    const optimisticMessage = {
      tempId,
      clientMessageId: submission.clientMessageId,
      conversationId: convId,
      senderId: currentUserId,
      content,
      status: "sending",
      createdAt: new Date().toISOString(),
      ...(optimisticReplyTo ? { replyTo: optimisticReplyTo } : {}),
    };

    if (!emitSocket(socket, scope, "send_message", { ...submission, tempId })) return false;
    undispatched.current = null;
    useMessageStore.getState().addMessage(optimisticMessage);
    useConversationStore.getState().updateConversationFromMessage(optimisticMessage);
    sessionTimeout(scope, () => reconcileUnconfirmed(tempId), 15_000);
    return true;
  }, [socket, scope, conversationId, userId, stopTyping]);

  const startTyping = useCallback(() => {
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
  }, [socket, scope, conversationId, stopTyping]);

  return { sendMessage, startTyping };
};

function reconcileUnconfirmed(tempId: string, code = "MESSAGE_CONFIRMATION_TIMEOUT") {
  const id = updatePending(tempId, "unknown", "Delivery unconfirmed. Check the conversation before sending again.", code);
  if (id && navigator.onLine !== false) void useMessageStore.getState().reconcilePending(id);
}

function updatePending(tempId: string | undefined, status: "unknown" | "failed", deliveryIssue: string, code: string) {
  if (!tempId) return;
  const store = useMessageStore.getState();
  for (const [id, messages] of Object.entries(store.messages)) {
    const pending = messages.find(message => message.tempId === tempId && !message._id &&
      (message.status === "sending" || message.status === "unknown"));
    if (pending && (pending.status !== status || pending.deliveryIssue !== deliveryIssue)) {
      if (process.env.NODE_ENV === "development") console.warn("Message delivery", { status, code });
      store.updateMessage(id, tempId, { status, deliveryIssue });
      return id;
    }
  }
}
