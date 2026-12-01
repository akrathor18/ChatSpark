import { Conversation } from "../models/conversations.model.js";
import { ConversationMember } from "../models/conversationMembers.model.js";
import { AppError } from "../utils/AppError.js";

export function requireObjectId(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new AppError(`Invalid ${label} ID`, 400);
  }
  return value.toLowerCase();
}

export async function requireConversationAccess(
  conversationId: unknown,
  userId: unknown,
  notFoundMessage = "Conversation not found"
) {
  const id = requireObjectId(conversationId, "conversation");
  if (typeof userId !== "string" || !/^[a-f0-9]{24}$/i.test(userId)) {
    throw new AppError("Unauthorized", 401);
  }

  const membership = await ConversationMember.findOne({ conversationId: id, userId })
    .select("_id");
  const conversation = membership && await Conversation.findById(id);
  if (!conversation) throw new AppError(notFoundMessage, 404);
  return conversation;
}

export async function getConversationMemberIds(conversationId: string) {
  const members = await ConversationMember.find({ conversationId }).select("userId");
  return new Set(members.map(member => member.userId.toString()));
}
