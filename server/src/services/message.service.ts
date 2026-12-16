import { Message } from "../models/message.model.js";
import { Conversation } from "../models/conversations.model.js";
import { getConversationMemberIds, requireConversationAccess, requireObjectId } from "./conversationAuthorization.service.js";
import { isBlockedService } from "./block.service.js";
import { AppError } from "../utils/AppError.js";
import { Types, type QueryFilter } from "mongoose";
import type { IMessage } from "../models/message.model.js";
import type { MessagePagination } from "./messagePagination.js";
import { encrypt, encryptToJson } from "../utils/encryption.js";

import { messageDto, replyPopulation } from "../utils/messageDto.js";

async function requireMessageAccess(messageId: unknown, userId: string) {
  const message = await Message.findById(requireObjectId(messageId, "message"));
  if (!message) throw new AppError("Message not found", 404);
  await requireConversationAccess(message.conversationId.toString(), userId, "Message not found");
  return message;
}

async function getVisibleReplyId(conversationId: string, replyTo: unknown, viewer: string) {
  if (!replyTo) return null;
  const reply = await Message.exists({ _id: replyTo, conversationId, deletedFor: { $nin: [new Types.ObjectId(viewer)] } });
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
    if (!await getVisibleReplyId(conversationId, replyTo, senderId)) {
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
    { $set: { isUnsent: true, content: { cipherText: "", iv: "", authTag: "" } } },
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
