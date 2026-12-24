import { Types } from "mongoose";
import type { IMessage } from "../models/message.model.js";
import { AppError } from "./AppError.js";
import { decrypt } from "../utils/encryption.js";

type Sender = Types.ObjectId | { _id: Types.ObjectId; name?: string; avatar?: string } | null;
type Preview = Pick<IMessage, "_id" | "conversationId" | "content" | "isUnsent" | "deletedFor"> & { senderId: Sender };

export function messageText(row: Pick<IMessage, "isUnsent" | "content">) {
  if (row.isUnsent) return "";
  if (typeof row.content === "string") return row.content;
  try {
    const { cipherText, iv, authTag } = row.content;
    return decrypt(cipherText, iv, authTag);
  } catch { return "[Decryption error]"; }
}

function publicSender(sender: Sender) {
  if (!sender || sender instanceof Types.ObjectId) return sender;
  return { _id: sender._id, name: sender.name, avatar: sender.avatar };
}

export function replyPopulation(conversationId: Types.ObjectId, viewer?: string) {
  return {
    path: "replyTo",
    match: { conversationId, ...(viewer && { deletedFor: { $nin: [new Types.ObjectId(viewer)] } }) },
    select: "conversationId content senderId isUnsent deletedFor",
    populate: { path: "senderId", select: "name" },
  };
}

// Only populated targets with an established conversation and visibility can carry content.
export function visibleReply(message: IMessage, viewer: string) {
  const reply = message.replyTo as Preview | Types.ObjectId | null | undefined;
  if (!reply || reply instanceof Types.ObjectId || String(reply.conversationId) !== String(message.conversationId)
    || !Array.isArray(reply.deletedFor) || reply.deletedFor.some(id => String(id) === viewer)) return null;
  return reply;
}

export function messageDto(message: IMessage, viewer: string) {
  if (message.deletedFor.some(id => String(id) === viewer)) throw new AppError("Message not found", 404);
  const target = visibleReply(message, viewer);
  const sender = publicSender(message.senderId);
  const senderId = sender instanceof Types.ObjectId ? sender : sender?._id;
  return {
    _id: message._id, conversationId: message.conversationId, senderId: sender,
    ...(message.clientMessageId && String(senderId) === viewer && { clientMessageId: message.clientMessageId }),
    content: messageText(message), status: message.status, isEdited: message.isEdited,
    editedAt: message.editedAt, isUnsent: message.isUnsent,
    createdAt: message.createdAt, updatedAt: message.updatedAt,
    replyTo: target && { _id: target._id, senderId: publicSender(target.senderId), isUnsent: target.isUnsent,
      content: messageText(target) },
  };
}
