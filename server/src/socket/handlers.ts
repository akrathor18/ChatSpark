import { Server, Socket } from "socket.io";
import { createMessage, unsendMessage } from "../services/message.service.js";
import { getConversationMemberIds, requireConversationAccess, requireObjectId } from "../services/conversationAuthorization.service.js";
import { AppError } from "../utils/AppError.js";
import { getConversationRecipientRooms } from "./conversationRecipients.js";
import { Message } from "../models/message.model.js";
import { User } from "../models/user.model.js";
import { decrypt } from "../utils/encryption.js";
import {
  sendMessageThrottle,
  typingThrottle,
  registerUserThrottle,
} from "./rateLimiter.socket.js";

/**
 * Decrypts the content field of a raw Mongoose message object before it is
 * emitted over the socket.  Returns the same object with content as a string.
 */
function decryptForEmit(msg: any): any {
  if (msg.isUnsent) return { ...msg, content: "" };
  try {
    const c = msg.content;
    if (!c || typeof c === "string") return msg;
    if (!c.cipherText || !c.iv || !c.authTag) return { ...msg, content: "" };
    return { ...msg, content: decrypt(c.cipherText, c.iv, c.authTag) };
  } catch {
    return { ...msg, content: "[Decryption error]" };
  }
}

/**
 * Decrypts top-level content AND the nested replyTo.content so the client
 * always receives fully-populated, plain-text reply previews — no page
 * refresh needed.
 */
function decryptForEmitFull(msg: any): any {
  let result = decryptForEmit(msg);

  if (result.replyTo && !result.replyTo.isUnsent) {
    const rt = result.replyTo;
    try {
      // rt.content is the encrypted sub-document when populated from MongoDB
      if (rt.content && typeof rt.content === "object" && rt.content.cipherText) {
        const { cipherText, iv, authTag } = rt.content;
        result = {
          ...result,
          replyTo: {
            ...rt,
            content: decrypt(cipherText, iv, authTag),
            senderName: rt.senderId?.name ?? undefined,
          },
        };
      } else if (typeof rt.content === "string") {
        // Already decrypted or plain (e.g. optimistic round-trip)
        result = {
          ...result,
          replyTo: {
            ...rt,
            senderName: rt.senderId?.name ?? undefined,
          },
        };
      }
    } catch {
      result = {
        ...result,
        replyTo: { ...rt, content: "[Decryption error]" },
      };
    }
  }

  return result;
}

interface OnlineUser {
  sockets: Set<string>;
  showOnlineStatus: boolean;
  readReceipts: boolean;
}

const onlineUsers = new Map<string, OnlineUser>();

export const registerHandlers = (io: Server, socket: Socket) => {

  //  Register user room for personal notifications
  socket.on("register_user", async () => {
    // Throttle: max 3 register_user calls per 60s per socket
    if (registerUserThrottle.isThrottled(socket.id)) {
      socket.emit("rate_limited", {
        event: "register_user",
        retryAfter: registerUserThrottle.retryAfterMs(socket.id),
      });
      return;
    }
    const userId = socket.data.userId as string;

    if (!userId) {
      socket.disconnect();
      return;
    }

    socket.join(`user_${userId}`);
    console.log(`Socket ${socket.id} registered to user_${userId}`);

    // Fetch user privacy settings
    const user = await User.findById(userId).select("privacySettings");
    const privacy = {
      showOnlineStatus: user?.privacySettings?.showOnlineStatus !== false,
      readReceipts: user?.privacySettings?.readReceipts !== false,
    };

    //  Track multiple sockets
    const isFirstConnection = !onlineUsers.has(userId);

    if (!onlineUsers.has(userId)) {
      onlineUsers.set(userId, {
        sockets: new Set(),
        ...privacy,
      });
    }

    onlineUsers.get(userId)!.sockets.add(socket.id);
    socket.data.userId = userId;
    socket.data.privacy = privacy;

    if (isFirstConnection && privacy.showOnlineStatus) {
      // Broadcast to others who have status enabled
      const publicUsers = Array.from(onlineUsers.entries())
        .filter(([id, data]) => id !== userId && data.showOnlineStatus)
        .map(([id]) => id);

      publicUsers.forEach(id => {
        io.to(`user_${id}`).emit("user_online", { userId });
      });
    }
  }
  );

  //  Join conversation room
  socket.on("join_conversation", async (conversationId: string) => {
    try {
      const conversation = await requireConversationAccess(conversationId, socket.data.userId);
      await socket.join(conversation._id.toString());
    } catch {
      socket.emit("join_conversation_failed", {
        conversationId: typeof conversationId === "string" ? conversationId : undefined,
        error: "Unauthorized",
      });
    }
  });

  //  Send message
  socket.on("send_message", async (data) => {
    // Throttle: max 5 messages per 3 seconds per socket
    if (sendMessageThrottle.isThrottled(socket.id)) {
      socket.emit("rate_limited", {
        event: "send_message",
        tempId: data?.tempId,
        retryAfter: sendMessageThrottle.retryAfterMs(socket.id),
      });
      return;
    }

    try {
      const { content, tempId, replyTo } = data ?? {};
      const senderId = socket.data.userId as string;
      if (typeof content !== "string" || !content) {
        throw new AppError("Invalid message content", 400);
      }

      const { message, restoredChat, memberIds } = await createMessage({
        conversationId: data?.conversationId,
        senderId,
        content,
        replyTo,
      });
      const conversationId = message.conversationId.toString();

      await message.populate({
        path: "replyTo",
        match: { conversationId },
        select: "content senderId isUnsent",
        populate: { path: "senderId", select: "name" },
      });
      const finalMessage = decryptForEmitFull({ ...message.toObject(), tempId });

      const otherMemberIds = [...memberIds].filter(id => id !== senderId);
      const recipients = await getConversationRecipientRooms(io, conversationId, memberIds, otherMemberIds);
      if (recipients.length) io.to(recipients).emit("receive_message", finalMessage);

      if (restoredChat) {
        io.to([...memberIds].map(id => `user_${id}`)).emit("chatRestored", { conversationId });
      }
    } catch (error) {
      if (error instanceof AppError && error.message === "Message blocked") {
        socket.emit("message_blocked", {
          conversationId: data.conversationId,
          tempId: data.tempId,
        });
        return;
      }
      socket.emit("message_failed", { tempId: data?.tempId, error: "Failed to save message" });
    }
  });

  socket.on("unsend_message", async (data) => {
    try {
      const requestedConversationId = requireObjectId(data?.conversationId, "conversation");
      const message = await unsendMessage(data?.messageId, socket.data.userId, requestedConversationId);
      const conversationId = message.conversationId.toString();
      const memberIds = await getConversationMemberIds(conversationId);
      const recipients = await getConversationRecipientRooms(io, conversationId, memberIds, memberIds);
      if (recipients.length) {
        io.to(recipients).emit("message_unsent", { conversationId, messageId: message._id.toString() });
      }
    } catch {
      socket.emit("unsend_failed", { messageId: data?.messageId, error: "Cannot unsend this message" });
    }
  });

  //  Mark messages as read via socket to notify sender
  socket.on("mark_read", async (data) => {
    try {
      const userId = socket.data.userId as string;
      const conversation = await requireConversationAccess(data?.conversationId, userId);
      const conversationId = conversation._id.toString();

      // Reciprocity: If reader has read receipts off, don't update anything
      const reader = onlineUsers.get(userId) ?? await User.findById(userId).select("privacySettings");
      if (!reader) return;
      const readerHasReceipts = "readReceipts" in reader
        ? reader.readReceipts
        : reader.privacySettings?.readReceipts !== false;

      if (!readerHasReceipts) return;

      const memberIds = await getConversationMemberIds(conversationId);
      if (!memberIds.delete(userId) || !memberIds.size) return;

      // Find messages sent to this user in this conversation that are not read
      const messages = await Message.find({
        conversationId,
        senderId: { $in: [...memberIds] },
        status: { $ne: "read" }
      });

      if (messages.length > 0) {
        // Group messages by sender and check their privacy settings
        const senders = [...new Set(messages.map(m => m.senderId.toString()))];
        const publicSenderIds: string[] = [];

        for (const senderId of senders) {
          let senderHasReceipts = true;
          const onlineSender = onlineUsers.get(senderId);

          if (onlineSender) {
            senderHasReceipts = onlineSender.readReceipts;
          } else {
            const senderUser = await User.findById(senderId).select("privacySettings");
            senderHasReceipts = senderUser?.privacySettings?.readReceipts !== false;
          }

          if (senderHasReceipts) {
            publicSenderIds.push(senderId);
          }
        }

        // Only update messages from senders who have read receipts ON
        const messagesToMark = messages.filter(m => publicSenderIds.includes(m.senderId.toString()));

        if (messagesToMark.length > 0) {
          const messageIds = messagesToMark.map(m => m._id);

          // Update statuses in DB
          await Message.updateMany(
            { conversationId, _id: { $in: messageIds } },
            { $set: { status: "read" } }
          );

          // Notify each public sender
          for (const senderId of publicSenderIds) {
            const senderMessages = messagesToMark.filter(m => m.senderId.toString() === senderId).map(m => m._id);
            if (senderMessages.length > 0) {
              io.to(`user_${senderId}`).emit("messages_read", {
                conversationId,
                readerId: userId,
                messageIds: senderMessages
              });
            }
          }

          // Notify the reader (to sync multiple devices)
          socket.emit("messages_read", {
            conversationId,
            readerId: userId,
            messageIds: messageIds
          });
        }
      }
    } catch (error) {
      if (!(error instanceof AppError)) console.error("Failed to mark socket messages as read");
    }
  });

  //  Handle disconnect
  socket.on("disconnect", async () => {
    const userId = socket.data.userId;
    const privacy = socket.data.privacy;

    // Clean up per-socket throttle state to prevent memory leaks
    sendMessageThrottle.cleanup(socket.id);
    typingThrottle.cleanup(socket.id);
    registerUserThrottle.cleanup(socket.id);

    if (!userId) return;

    const userData = onlineUsers.get(userId);

    if (userData) {
      userData.sockets.delete(socket.id);

      //  Only if NO sockets left
      if (userData.sockets.size === 0) {
        onlineUsers.delete(userId);

        console.log(`User ${userId} is offline`);

        const lastSeen = new Date();

        await User.findByIdAndUpdate(userId, {
          lastSeen,
        });

        if (privacy?.showOnlineStatus) {
          // Only notify users who have status enabled
          const publicUsers = Array.from(onlineUsers.entries())
            .filter(([id, data]) => data.showOnlineStatus)
            .map(([id]) => id);

          publicUsers.forEach(id => {
            io.to(`user_${id}`).emit("user_offline", { userId, lastSeen });
          });
        }
      }
    }
  });

  socket.on("get_online_users", () => {
    const userId = socket.data.userId;
    const privacy = socket.data.privacy;

    if (!userId || !privacy?.showOnlineStatus) {
      socket.emit("online_users", []);
      return;
    }

    // Only return users who also have status enabled
    const publicUsers = Array.from(onlineUsers.entries())
      .filter(([id, data]) => data.showOnlineStatus)
      .map(([id]) => id);

    socket.emit("online_users", publicUsers);
  });

  const emitTyping = async (event: "typing" | "stop_typing", data: { conversationId?: unknown }) => {
    const userId = socket.data.userId as string;
    if (!socket.data.privacy?.showOnlineStatus) return;
    if (event === "typing" && typingThrottle.isThrottled(socket.id)) return;

    try {
      const conversation = await requireConversationAccess(data?.conversationId, userId);
      const conversationId = conversation._id.toString();
      const memberIds = await getConversationMemberIds(conversationId);
      if (!memberIds.delete(userId)) return;

      const rooms = [...memberIds]
        .filter(id => onlineUsers.get(id)?.showOnlineStatus)
        .map(id => `user_${id}`);
      if (rooms.length) io.to(rooms).emit(event, { conversationId, userId });
    } catch (error) {
      if (!(error instanceof AppError)) console.error("Failed to send typing event");
    }
  };

  socket.on("typing", data => emitTyping("typing", data));
  socket.on("stop_typing", data => emitTyping("stop_typing", data));
};
