import { Message, messageSubmissionIndex } from "../models/message.model.js";
import { Conversation } from "../models/conversations.model.js";
import { User } from "../models/user.model.js";
import { getConversationMemberIds, requireConversationAccess, requireObjectId } from "./conversationAuthorization.service.js";
import { isBlockedService } from "./block.service.js";
import { requireOutboxSession, type OutboxIdentity } from "./outboxSession.service.js";
import { AppError } from "../utils/AppError.js";
import { mongo, Types, type ClientSession, type QueryFilter } from "mongoose";
import type { IMessage } from "../models/message.model.js";
import type { MessagePagination } from "./messagePagination.js";
import { encrypt, encryptToJson, messageSubmissionFingerprint } from "../utils/encryption.js";

import { messageDto, replyPopulation } from "../utils/messageDto.js";

async function requireMessageAccess(messageId: unknown, userId: string) {
  const message = await Message.findById(requireObjectId(messageId, "message"));
  if (!message) throw new AppError("Message not found", 404);
  await requireConversationAccess(message.conversationId.toString(), userId, "Message not found");
  return message;
}

async function getVisibleReplyId(conversationId: string, replyTo: unknown, viewer: string, replay: boolean) {
  if (!replyTo) return null;
  const reply = await Message.exists({ _id: replyTo, conversationId, deletedFor: { $nin: [new Types.ObjectId(viewer)] },
    ...(replay && { isUnsent: { $ne: true } }) });
  return reply?._id ?? null;
}

async function authorizeSend(conversationId: string, senderId: string) {
  const conversation = await requireConversationAccess(conversationId, senderId);
  const memberIds = await getConversationMemberIds(String(conversation._id));
  if (!memberIds.has(senderId)) throw new AppError("Conversation not found", 404);
  for (const memberId of memberIds) {
    if (memberId === senderId) continue;
    const block = await isBlockedService(senderId, memberId);
    if (block.blockedByA || block.blockedByB) {
      throw new AppError("Message blocked", 403);
    }
  }
  return { conversation, memberIds };
}

let verifiedIndexDatabase: typeof Message.db.db;

async function requireSubmissionIndex() {
  const database = Message.db.db;
  if (database && verifiedIndexDatabase === database) return;
  const { name, partialFilterExpression } = messageSubmissionIndex;
  const indexes = await Message.listIndexes();
  const ready = indexes.some(index => index.name === name && index.unique === true && !index.hidden &&
    Object.keys(index.key).join(",") === "senderId,clientMessageId" &&
    index.key.senderId === 1 && index.key.clientMessageId === 1 &&
    JSON.stringify(index.partialFilterExpression) === JSON.stringify(partialFilterExpression));
  if (!ready) throw new AppError("Message delivery is temporarily unavailable", 503, "MESSAGE_INDEX_UNAVAILABLE");
  verifiedIndexDatabase = database;
}

function submissionQuery(senderId: string, clientMessageId: string) {
  return Message.findOne({ senderId, clientMessageId })
    .hint(messageSubmissionIndex.name);
}

function isSubmissionCollision(error: unknown) {
  return error instanceof mongo.MongoServerError && error.code === 11000 &&
    error.keyPattern?.senderId === 1 && error.keyPattern?.clientMessageId === 1;
}

function parseClientMessageId(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length !== 36 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw new AppError("Invalid client message ID", 400);
  }
  return value;
}

export const createMessage = async ({
  conversationId, senderId, content, replyTo, clientMessageId: requestedClientMessageId, outbox,
}: {
  conversationId: string;
  senderId: string;
  content: string;
  replyTo?: string | null;
  clientMessageId?: unknown;
  outbox?: OutboxIdentity;
}) => {
  if (typeof content !== "string" || !content) throw new AppError("Invalid message content", 400);
  if (outbox && (content.length > 10_000 || !content.trim())) {
    throw new AppError("Invalid outbox message content", 400, "OUTBOX_MESSAGE_INVALID");
  }
  const clientMessageId = parseClientMessageId(requestedClientMessageId);
  if (outbox && (!clientMessageId || outbox.accountId !== senderId)) throw new AppError("Invalid outbox submission", 400);
  if (outbox) await requireOutboxSession(outbox);
  const { conversation, memberIds } = await authorizeSend(conversationId, senderId);
  if (outbox && conversation.deletedFor.some(row => String(row.user) === senderId)) {
    throw new AppError("Conversation not found", 404);
  }
  conversationId = String(conversation._id);
  const replyId = replyTo == null ? null : requireObjectId(replyTo, "reply message");

  async function validateReply() {
    if (replyId && !await getVisibleReplyId(conversationId, replyId, senderId, !!outbox)) {
      throw new AppError("Reply message not found", 404);
    }
  }

  async function persist(session?: ClientSession, fingerprint?: string) {
    if (outbox) await requireOutboxSession(outbox, session);
    const encryptedContent = encrypt(content);
    const fields = {
      conversationId, senderId, content: encryptedContent, ...(replyId && { replyTo: replyId }),
      ...(fingerprint && { clientMessageId, submissionFingerprint: fingerprint }),
    };
    const message = session
      ? await new Message(fields).save({ session })
      : await Message.create(fields);
    const previous = await Conversation.findOneAndUpdate({ _id: conversationId,
      ...(outbox && { "deletedFor.user": { $ne: senderId } }) }, {
      $set: {
        lastMessageId: message._id,
        lastMessage: encryptToJson(content),
        lastMessageAt: message.createdAt,
        deletedFor: [],
      },
    }, session ? { session } : {});
    if (!previous) throw new AppError("Conversation not found", 404);
    return { message, restoredChat: previous.deletedFor.length > 0, duplicate: false, memberIds };
  }

  // Legacy clients can still submit messages without a key.
  if (clientMessageId === undefined) {
    await validateReply();
    return persist();
  }

  await requireSubmissionIndex();
  const fingerprint = messageSubmissionFingerprint(content);
  const lookup = () => submissionQuery(senderId, clientMessageId);
  const duplicate = async () => {
    if (outbox) await requireOutboxSession(outbox);
    if (!await User.exists({ _id: senderId })) throw new AppError("Unauthorized", 401);
    const access = await authorizeSend(conversationId, senderId);
    const existing = await lookup().select("+submissionFingerprint");
    if (!existing) throw new AppError("Message not found", 404);
    const conflict = () => new AppError("Client message ID already used", 409, "MESSAGE_ID_CONFLICT");
    if (String(existing.conversationId) !== conversationId) throw conflict();
    if (existing.isUnsent || existing.deletedFor.some(id => String(id) === senderId) ||
      access.conversation.deletedFor.some(row => String(row.user) === senderId)) {
      throw new AppError("Message not found", 404);
    }
    if (existing.submissionFingerprint !== fingerprint ||
      (existing.replyTo ? String(existing.replyTo) : null) !== replyId) throw conflict();
    return { message: existing, restoredChat: false, duplicate: true, memberIds: access.memberIds };
  };

  if (await lookup().select("_id").lean()) return duplicate();
  await validateReply();
  try {
    // Driver retries may rerun the callback. Keep all delivery outside the transaction.
    return await Message.db.transaction(session => persist(session, fingerprint), {
      writeConcern: { w: "majority" },
    });
  } catch (error) {
    if (!isSubmissionCollision(error)) throw error;
    return duplicate();
  }
};

export const getConversationMessages = async (
  conversationId: string,
  userId: string
) => (await getMessageHistory(conversationId, userId, { mode: "legacy", limit: 20 })).messages;

export async function getMessageHistory(conversationId: string, userId: string, pagination: MessagePagination) {
  const conversation = await requireConversationAccess(conversationId, userId);
  const visibility: QueryFilter<IMessage> = {
    conversationId: conversation._id,
    deletedFor: { $nin: [new Types.ObjectId(userId)] },
  };
  let query = visibility;
  if (pagination.mode === "cursor" && pagination.before) {
    const { createdAt, id } = pagination.before;
    query = { $and: [visibility, { $or: [
      { createdAt: { $lt: createdAt } },
      { createdAt, _id: { $lt: id } },
    ] }] };
  } else if (pagination.mode === "legacy" && pagination.before) {
    query = { ...visibility, createdAt: { $lt: pagination.before } };
  }
  const rows = await Message.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(pagination.limit + (pagination.mode === "cursor" ? 1 : 0));
  const hasMore = rows.length > pagination.limit;
  const retained = rows.slice(0, pagination.limit);
  const boundary = retained.at(-1);
  const nextCursor = hasMore && boundary
    ? { createdAt: boundary.createdAt.toISOString(), id: boundary._id.toHexString() } : null;
  if (retained.length) await Message.populate(retained, replyPopulation(conversation._id, userId));
  const messages = retained.reverse().map(message => messageDto(message, userId));
  return { messages, nextCursor, hasMore };
}

export const unsendMessage = async (
  messageId: string,
  userId: string,
  socketConversationId?: string
) => {
  const message = await requireMessageAccess(messageId, userId);
  const conversationId = message.conversationId.toString();
  if (socketConversationId !== undefined &&
      requireObjectId(socketConversationId, "conversation") !== conversationId) {
    throw new AppError("Message not found", 404);
  }
  if (message.senderId.toString() !== userId) {
    throw new AppError("You can only unsend your own messages", 403);
  }
  if (message.isUnsent) {
    if (socketConversationId !== undefined) return message;
    throw new AppError("Message already unsent", 400);
  }

  if (message.deletedFor.some(id => String(id) === userId)) throw new AppError("Message not found", 404);
  const updated = await Message.findOneAndUpdate(
    { _id: message._id, conversationId, senderId: userId, isUnsent: { $ne: true } },
    { $set: { isUnsent: true, content: { cipherText: "", iv: "", authTag: "" } },
      $unset: { submissionFingerprint: "" } },
    { new: true }
  );
  if (!updated) throw new AppError("Message not found", 404);
  if (socketConversationId !== undefined) return updated;
  return serializeForViewer(updated, userId);
};

export const deleteMessageForUser = async (messageId: string, userId: string) => {
  const message = await requireMessageAccess(messageId, userId);
  await Message.updateOne(
    { _id: message._id, conversationId: message.conversationId },
    { $addToSet: { deletedFor: userId } }
  );
};

export const getMessageInfo = async (messageId: string, userId: string) => {
  const message = await requireMessageAccess(messageId, userId);
  if (message.deletedFor.some(id => id.toString() === userId)) {
    throw new AppError("Message not found", 404);
  }

  await message.populate({ path: "senderId", select: "name avatar" });
  return serializeForViewer(message, userId);
};

export const editMessageRecord = async (
  messageId: string,
  userId: string,
  newContent: string
) => {
  const message = await requireMessageAccess(messageId, userId);
  if (message.senderId.toString() !== userId) {
    throw new AppError("You can only edit your own messages", 403);
  }
  if (message.isUnsent) {
    throw new AppError("Cannot edit an unsent message", 400);
  }

  // Enforce the 15-minute edit window
  const EDIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
  const ageMs = Date.now() - new Date(message.createdAt).getTime();
  if (ageMs > EDIT_WINDOW_MS) {
    throw new AppError("Messages can only be edited within 15 minutes of sending", 409);
  }

  // Encrypt the new content before persisting (same as createMessage)
  const encryptedContent = encrypt(newContent);

  if (message.deletedFor.some(id => String(id) === userId)) throw new AppError("Message not found", 404);

  // Atomic update — one round-trip to MongoDB
  const updated = await Message.findOneAndUpdate(
    { _id: message._id, conversationId: message.conversationId, senderId: userId, isUnsent: { $ne: true } },
    {
      $set: {
        content: encryptedContent,
        isEdited: true,
        editedAt: new Date(),
      },
    },
    { new: true }
  );

  if (!updated) throw new AppError("Message not found", 404);

  await updated.populate(replyPopulation(updated.conversationId));
  return updated;
};

export async function serializeForViewer(message: IMessage, userId: string) {
  if (message.deletedFor.some(id => String(id) === userId)) throw new AppError("Message not found", 404);
  await message.populate(replyPopulation(message.conversationId, userId));
  return messageDto(message, userId);
}

export async function editMessage(messageId: string, userId: string, content: string) {
  return messageDto(await editMessageRecord(messageId, userId, content), userId);
}
