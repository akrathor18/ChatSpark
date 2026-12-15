import { Message } from "../models/message.model.js";
import { Conversation } from "../models/conversations.model.js";
import { getConversationMemberIds, requireConversationAccess, requireObjectId } from "./conversationAuthorization.service.js";
import { isBlockedService } from "./block.service.js";
import { AppError } from "../utils/AppError.js";
import { Types, type QueryFilter } from "mongoose";
import type { IMessage } from "../models/message.model.js";
import type { MessagePagination } from "./messagePagination.js";
import {
  encrypt,
  decrypt,
  encryptToJson,
} from "../utils/encryption.js";

// ─── Shared helper ─────────────────────────────────────────────────────────

/**
 * Decrypts a message's content field in place, returning a plain object
 * where `content` is a string.  Unsent messages are returned unchanged
 * (their content is already an empty sentinel).
 */
function decryptMessageContent(msg: any): any {
  if (msg.isUnsent) {
    return { ...msg, content: "" };
  }

  try {
    const { cipherText, iv, authTag } = msg.content ?? {};

    // Handle optimistic / in-transit messages that already carry a string
    if (typeof msg.content === "string") return msg;

    // Empty sentinel (should not normally reach the client, but guard anyway)
    if (!cipherText || !iv || !authTag) return { ...msg, content: "" };

    return { ...msg, content: decrypt(cipherText, iv, authTag) };
  } catch {
    return { ...msg, content: "[Decryption error]" };
  }
}

// ─── Service functions ──────────────────────────────────────────────────────

async function requireMessageAccess(messageId: unknown, userId: string) {
  const message = await Message.findById(requireObjectId(messageId, "message"));
  if (!message) throw new AppError("Message not found", 404);
  await requireConversationAccess(message.conversationId.toString(), userId, "Message not found");
  return message;
}

async function getVisibleReplyId(conversationId: string, replyTo: unknown) {
  if (!replyTo) return null;
  const reply = await Message.exists({ _id: replyTo, conversationId });
  return reply?._id ?? null;
}

export const createMessage = async ({
  conversationId,
  senderId,
  content,
  replyTo,
}: {
  conversationId: string;
  senderId: string;
  content: string;
  replyTo?: string;
}) => {
  const conversation = await requireConversationAccess(conversationId, senderId);
  conversationId = conversation._id.toString();
  const memberIds = await getConversationMemberIds(conversationId);
  if (!memberIds.has(senderId)) throw new AppError("Conversation not found", 404);

  if (replyTo !== undefined && replyTo !== null) {
    replyTo = requireObjectId(replyTo, "reply message");
    if (!await getVisibleReplyId(conversationId, replyTo)) {
      throw new AppError("Reply message not found", 404);
    }
  }

  for (const memberId of memberIds) {
    if (memberId === senderId) continue;
    const block = await isBlockedService(senderId, memberId);
    if (block.blockedByA || block.blockedByB) {
      throw new AppError("Message blocked", 403);
    }
  }

  // Encrypt the message body before persisting
  const encryptedContent = encrypt(content);

  const message = await Message.create({
    conversationId,
    senderId,
    content: encryptedContent,
    ...(replyTo ? { replyTo } : {}),
  });

  // Update lastMessage + restore chat for anyone who soft-deleted it
  const hadDeletedUsers =
    conversation.deletedFor.length > 0;

  // Encrypt the lastMessage preview stored on the conversation document
  const encryptedLastMessage = encryptToJson(content);

  await Conversation.findByIdAndUpdate(conversationId, {
    $set: {
      lastMessageId: message._id,
      lastMessage: encryptedLastMessage,
      lastMessageAt: new Date(),
      deletedFor: [],
    },
  });

  return { message, restoredChat: hadDeletedUsers, memberIds };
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
  if (retained.length) await Message.populate(retained, {
      path: "replyTo",
      match: { conversationId: conversation._id },
      select: "content senderId isUnsent",
      populate: {
        path: "senderId",
        select: "name",
      },
    });

  // Decrypt and serialize for the client
  const messages = retained.reverse().map((msg) => {
    const plain = msg.toObject();
    const decrypted = decryptMessageContent(plain);

    // Decrypt the nested replyTo.content if present
    if (decrypted.replyTo && !decrypted.replyTo.isUnsent) {
      try {
        const rt = decrypted.replyTo;
        if (rt.content && typeof rt.content === "object") {
          const { cipherText, iv, authTag } = rt.content;
          decrypted.replyTo = {
            ...rt,
            content: decrypt(cipherText, iv, authTag),
          };
        }
      } catch {
        decrypted.replyTo = { ...decrypted.replyTo, content: "[Decryption error]" };
      }
    }

    return decrypted;
  });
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

  const replyTo = socketConversationId === undefined
    ? await getVisibleReplyId(conversationId, message.replyTo)
    : null;
  const updated = await Message.findOneAndUpdate(
    { _id: message._id, conversationId, senderId: userId, isUnsent: { $ne: true } },
    { $set: { isUnsent: true, content: { cipherText: "", iv: "", authTag: "" } } },
    { new: true }
  );
  if (!updated) throw new AppError("Message not found", 404);
  // Filter the REST response without changing the stored reply reference.
  if (socketConversationId === undefined) updated.set("replyTo", replyTo);
  return updated;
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

  await message.populate([
    { path: "senderId", select: "name avatar email" },
    {
      path: "replyTo",
      match: { conversationId: message.conversationId },
      select: "content senderId",
      populate: { path: "senderId", select: "name" },
    },
  ]);
  return decryptMessageContent(message.toObject());
};

export const editMessage = async (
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

  const replyTo = await getVisibleReplyId(message.conversationId.toString(), message.replyTo);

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
  ).lean();

  if (!updated) throw new AppError("Message not found", 404);

  // Decrypt before returning to caller so the controller / socket get plain text
  return decryptMessageContent({ ...updated, replyTo });
};
