import { Server, Socket } from "socket.io";
import { createMessage, serializeForViewer, unsendMessage } from "../services/message.service.js";
import { logMessageDeliveryFailure } from "../utils/logMessageDeliveryFailure.js";
import { getConversationMemberIds, requireConversationAccess, requireObjectId } from "../services/conversationAuthorization.service.js";
import { isBlockedService } from "../services/block.service.js";
import { AppError } from "../utils/AppError.js";
import { emitMessageToViewers, getConversationRecipientRooms } from "./conversationRecipients.js";
import { Message } from "../models/message.model.js";
import { User } from "../models/user.model.js";
import { replyPopulation } from "../utils/messageDto.js";
import { presenceEnabled } from "../utils/presencePrivacy.js";
import {
  sendMessageThrottle,
  typingThrottle,
  registerUserThrottle,
} from "./rateLimiter.socket.js";

interface OnlineUser {
  sockets: Set<string>;
  showOnlineStatus: boolean;
  readReceipts: boolean;
}

const onlineUsers = new Map<string, OnlineUser>();

export const registerHandlers = (io: Server, socket: Socket) => {

  type Registration = { ok: true } | { ok: false; code: "SESSION_INVALID" | "TEMPORARY_UNAVAILABLE" }
    | { ok: false; code: "RATE_LIMITED"; retryAfterMs: number };
  let registered = false;
  let registration: Promise<Registration> | undefined;
  const valid = () => socket.connected && Date.now() < socket.data.sessionExpiresAt;

  async function enroll(): Promise<Registration> {
    const userId = socket.data.userId as string;
    if (!userId || !valid()) return { ok: false, code: "SESSION_INVALID" };
    if (registerUserThrottle.isThrottled(socket.id)) {
      const retryAfterMs = registerUserThrottle.retryAfterMs(socket.id);
      socket.emit("rate_limited", { event: "register_user", retryAfter: retryAfterMs });
      return { ok: false, code: "RATE_LIMITED", retryAfterMs };
    }
    const user = await User.findById(userId).select("privacySettings").lean();
    if (!user || !valid()) return { ok: false, code: "SESSION_INVALID" };
    const privacy = {
      showOnlineStatus: presenceEnabled(user.privacySettings),
      readReceipts: user.privacySettings?.readReceipts !== false,
    };
    const room = `user_${userId}`;
    await socket.join(room);
    if (!valid()) {
      await socket.leave(room);
      return { ok: false, code: "SESSION_INVALID" };
    }
    const previous = onlineUsers.get(userId);
    const sockets = previous?.sockets ?? new Set<string>();
    sockets.add(socket.id);
    onlineUsers.set(userId, { sockets, ...privacy });
    socket.data.privacy = privacy;
    registered = true;
    if (!previous && privacy.showOnlineStatus) {
      for (const [id, other] of onlineUsers) {
        if (id !== userId && other.showOnlineStatus) io.to(`user_${id}`).emit("user_online", { userId });
      }
    }
    return { ok: true };
  }

  socket.on("register_user", async (ack?: (result: Registration) => void) => {
    let result: Registration;
    if (!valid()) result = { ok: false, code: "SESSION_INVALID" };
    else if (registered) result = { ok: true };
    else {
      registration ??= enroll().catch((): Registration => ({ ok: false, code: "TEMPORARY_UNAVAILABLE" }))
        .finally(() => { registration = undefined; });
      result = await registration;
    }
    if (typeof ack === "function") ack(valid() ? result : { ok: false, code: "SESSION_INVALID" });
  });

  // A single worker owns adapter operations. New selections replace the queued intent.
  type SelectionReply = { ok: true; conversationId: string | null; canSend: boolean }
    | { ok: false; code: string };
  type Intent = { id: string | null; revision: number; result: Promise<SelectionReply>;
    finish: (reply: SelectionReply) => void };
  let revision = 0;
  let pending: Intent | undefined;
  let running: Intent | undefined;
  let activeRoom: string | null = null;
  async function applySelection(intent: Intent): Promise<SelectionReply> {
    const current = () => valid() && intent.revision === revision;
    const superseded = { ok: false, code: "SUPERSEDED" } as const;
    if (activeRoom && activeRoom !== intent.id) {
      await socket.leave(activeRoom);
      activeRoom = null;
    }
    if (!current()) return superseded;
    if (!intent.id) return { ok: true, conversationId: null, canSend: false };
    const userId = socket.data.userId as string;
    const conversation = await requireConversationAccess(intent.id, userId);
    const room = conversation._id.toString();
    if (!current()) return superseded;
    const participants = await getConversationMemberIds(room);
    if (!participants.delete(userId)) return { ok: false, code: "UNAVAILABLE" };
    let canSend = true;
    for (const peer of participants) {
      const policy = await isBlockedService(userId, peer);
      if (policy.blockedByA || policy.blockedByB) { canSend = false; break; }
    }
    if (!current()) return superseded;
    await socket.join(room);
    if (!current()) {
      await socket.leave(room);
      activeRoom = null;
      return superseded;
    }
    activeRoom = room;
    return { ok: true, conversationId: room, canSend };
  }
  async function drainSelections() {
    while (pending) {
      const intent = pending;
      pending = undefined;
      running = intent;
      try {
        intent.finish(await applySelection(intent));
      } catch (error) {
        if (activeRoom === intent.id && activeRoom) {
          await socket.leave(activeRoom);
          activeRoom = null;
        }
        intent.finish({ ok: false, code: error instanceof AppError && error.statusCode === 404
          ? "UNAVAILABLE" : "TEMPORARY_UNAVAILABLE" });
      } finally { running = undefined; }
    }
  }
  socket.on("set_active_conversation", async (payload: unknown, ack: unknown) => {
    if (typeof ack !== "function") return;
    if (!registered || !valid()) { ack({ ok: false, code: "TEMPORARY_UNAVAILABLE" }); return; }
    if (!payload || typeof payload !== "object" || !("conversationId" in payload)) {
      ack({ ok: false, code: "INVALID_SELECTION" }); return;
    }
    let id: string | null;
    try { id = payload.conversationId === null ? null : requireObjectId(payload.conversationId, "conversation"); }
    catch { ack({ ok: false, code: "INVALID_SELECTION" }); return; }
    let intent = pending ?? running;
    if (!intent || intent.id !== id || intent.revision !== revision) {
      pending?.finish({ ok: false, code: "SUPERSEDED" });
      let finish!: Intent["finish"];
      const result = new Promise<SelectionReply>(resolve => { finish = resolve; });
      intent = { id, revision: ++revision, result, finish };
      pending = intent;
      if (!running) void drainSelections();
    }
    const result = await intent.result;
    if (valid()) ack(intent.revision === revision ? result : { ok: false, code: "SUPERSEDED" });
  });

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
    if (!valid()) return;
    // Throttle: max 5 messages per 3 seconds per socket
    if (sendMessageThrottle.isThrottled(socket.id)) {
      socket.emit("rate_limited", {
        event: "send_message",
        tempId: data?.tempId,
        retryAfter: sendMessageThrottle.retryAfterMs(socket.id),
      });
      return;
    }

    let committed = false;
    try {
      const { content, tempId, replyTo, clientMessageId } = data ?? {};
      const senderId = socket.data.userId as string;

      const { message, restoredChat, duplicate } = await createMessage({
        conversationId: data?.conversationId,
        senderId,
        content,
        replyTo,
        clientMessageId,
      });
      committed = true;
      if (duplicate) {
        const dto = await serializeForViewer(message, senderId);
        if (valid()) socket.emit("message_confirmed", { ...dto, ...(typeof tempId === "string" && { tempId }) });
        return;
      }
      const conversationId = message.conversationId.toString();

      const current = await Message.findById(message._id);
      if (!current) throw new AppError("Canonical message missing", 404, "MESSAGE_CONFIRMATION_UNAVAILABLE");
      await current.populate(replyPopulation(current.conversationId));
      const memberIds = await getConversationMemberIds(conversationId);
      await emitMessageToViewers(io, current, memberIds, "receive_message", socket, tempId);

      if (restoredChat) {
        io.to([...memberIds].map(id => `user_${id}`)).emit("chatRestored", { conversationId });
      }
    } catch (error) {
      logMessageDeliveryFailure("socket", error, committed);
      if (!valid()) return;
      if (error instanceof AppError && error.message === "Message blocked") {
        socket.emit("message_blocked", {
          conversationId: data.conversationId,
          tempId: data.tempId,
        });
        return;
      }
      const code = committed ? "MESSAGE_CONFIRMATION_UNAVAILABLE" : error instanceof AppError
        ? error.code ?? (error.statusCode < 500 ? "MESSAGE_REJECTED" : "MESSAGE_DELIVERY_UNKNOWN")
        : "MESSAGE_DELIVERY_UNKNOWN";
      socket.emit("message_failed", { tempId: data?.tempId, error: "Message delivery failed", code });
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
      const reader = onlineUsers.get(userId) ?? await User.findById(userId).select("privacySettings.readReceipts").lean();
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
      }).select("_id senderId").lean();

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
            const senderUser = await User.findById(senderId).select("privacySettings.readReceipts").lean();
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

  socket.on("get_online_users", async (ack?: (result: unknown) => void) => {
    if (registration) await registration;
    if (!registered || !valid()) {
      if (typeof ack === "function") ack({ ok: false, code: "TEMPORARY_UNAVAILABLE" });
      else socket.emit("online_users", []);
      return;
    }
    const users = socket.data.privacy?.showOnlineStatus
      ? Array.from(onlineUsers).filter(([, data]) => data.showOnlineStatus).map(([id]) => id)
      : [];
    if (typeof ack === "function") ack({ ok: true, users });
    else socket.emit("online_users", users);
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
