import { toConversationParticipant } from "../utils/userDto.js";
import { requireConversationAccess } from "./conversationAuthorization.service.js";
import { AppError } from "../utils/AppError.js";
import { Conversation } from "../models/conversations.model.js";
import { ConversationMember } from "../models/conversationMembers.model.js";
import { Message } from "../models/message.model.js";
import { isBlockedService } from "./block.service.js";
import { messageText } from "../utils/messageDto.js";
import { User } from "../models/user.model.js";
import { presenceEnabled } from "../utils/presencePrivacy.js";

import mongoose from "mongoose";

async function viewerAllowsPresence(userId: string) {
  try {
    const viewer = await User.findById(userId).select("privacySettings.showOnlineStatus").lean();
    return presenceEnabled(viewer?.privacySettings);
  } catch {
    return false;
  }
}

export async function canonicalPreviews(conversations: { _id: mongoose.Types.ObjectId; lastMessageId?: mongoose.Types.ObjectId | null }[], viewer: string) {
  const ids = conversations.flatMap(row => row.lastMessageId ? [row.lastMessageId] : []);
  const previews = new Map<string, string>();
  if (!ids.length) return previews;
  const rows = await Message.find({ _id: { $in: ids }, conversationId: { $in: conversations.map(row => row._id) },
    isUnsent: false, deletedFor: { $nin: [new mongoose.Types.ObjectId(viewer)] } }).select("conversationId content isUnsent").lean();
  const expected = new Map(conversations.map(row => [String(row._id), String(row.lastMessageId)]));
  for (const row of rows) {
    const id = String(row.conversationId);
    if (expected.get(id) === String(row._id)) previews.set(id, messageText(row));
  }
  return previews;
}

// Membership is checked independently of the paginated sidebar. Soft deletion
// affects sidebar visibility, while history and room access retain membership semantics.
export async function getConversationDescriptorService(conversationId: string, viewer: string) {
  const conversation = await requireConversationAccess(conversationId, viewer);
  const [members, viewerVisible, previews, membership] = await Promise.all([
    ConversationMember.find({ conversationId: conversation._id, userId: { $ne: viewer } })
      .populate("userId", "name username avatar lastSeen privacySettings.showOnlineStatus").lean(),
    viewerAllowsPresence(viewer), canonicalPreviews([conversation], viewer),
    ConversationMember.findOne({ conversationId: conversation._id, userId: viewer }).select("lastReadAt").lean(),
  ]);
  if (!membership) throw new AppError("Conversation not found", 404);
  const participants = members.map(member => toConversationParticipant(member.userId, viewerVisible));
  const policies = await Promise.all(members.map(member => isBlockedService(viewer, String((member.userId as any)?._id ?? member.userId))));
  const canSend = members.length > 0 && participants.every(Boolean) && policies.every(policy => !policy.blockedByA && !policy.blockedByB);
  const preview = previews.get(String(conversation._id));
  return { conversationId: conversation._id, type: conversation.type,
    user: conversation.type === "direct" ? participants[0] ?? null : participants,
    lastMessage: preview ?? null, lastMessageId: preview !== undefined ? conversation.lastMessageId : null,
    lastMessageAt: conversation.lastMessageAt, canSend };
}

export const createConversationService = async (
  currentUserId: string,
  userId: string
) => {
  if (!userId) {
    throw new Error("UserId is required");
  }

  if (currentUserId === userId) {
    throw new Error("Cannot create conversation with yourself");
  }

  // Check block status in both directions
  const blockStatus = await isBlockedService(currentUserId, userId);
  if (blockStatus.blockedByA || blockStatus.blockedByB) {
    throw new Error("Cannot create conversation with this user");
  }

  //  Find user's conversations
  const currentUserConversations = await ConversationMember.find({
    userId: currentUserId,
  }).select("conversationId");

  const conversationIds = currentUserConversations.map(
    (c) => c.conversationId
  );

  // Check existing
  const existingConversation = await ConversationMember.findOne({
    conversationId: { $in: conversationIds },
    userId: userId,
  });

  // EXISTING CASE
  if (existingConversation) {
    const conversation = await Conversation.findById(
      existingConversation.conversationId
    );

    if (!conversation) {
      throw new Error("Conversation not found (data inconsistency)");
    }

    const otherMember = await ConversationMember.findOne({
      conversationId: conversation._id,
      userId: { $ne: currentUserId },
    }).populate("userId", "name username avatar lastSeen privacySettings.showOnlineStatus").lean();

    return {
      conversationId: conversation._id,
      user: toConversationParticipant(otherMember?.userId, await viewerAllowsPresence(currentUserId)),
      type: conversation.type,
      lastMessage: (await canonicalPreviews([conversation], currentUserId)).get(String(conversation._id)) ?? null,
      lastMessageAt: conversation.lastMessageAt,
      isExisting: true,
    };
  }

  //  CREATE WITH TRANSACTION
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    // Create conversation
    const [newConversation] = await Conversation.create(
      [
        {
          type: "direct",
          createdBy: currentUserId,
        },
      ],
      { session }
    );

    if (!newConversation) {
      throw new Error("Failed to create conversation");
    }

    // Add members
    await ConversationMember.insertMany(
      [
        {
          conversationId: newConversation._id,
          userId: currentUserId,
        },
        {
          conversationId: newConversation._id,
          userId: userId,
        },
      ],
      { session }
    );

    //  Commit
    await session.commitTransaction();
    session.endSession();

    // 3. Fetch other user AFTER commit
    const otherMember = await ConversationMember.findOne({
      conversationId: newConversation._id,
      userId: userId,
    }).populate("userId", "name username email avatar lastSeen privacySettings.showOnlineStatus").lean();

    return {
      conversationId: newConversation._id,
      user: toConversationParticipant(otherMember?.userId, await viewerAllowsPresence(currentUserId)),
      type: newConversation.type,
      lastMessage: null,
      lastMessageAt: null,
      isExisting: false,
    };

  } catch (error) {
    // Rollback
    await session.abortTransaction();
    session.endSession();
    throw error;
  }
};

export const getUserConversationsService = async (userId: string, page = 1, limit = 20) => {
  const skip = (page - 1) * limit;

  // Query 1: get conversation IDs the user belongs to
  const memberships = await ConversationMember.find({ userId })
    .select("conversationId lastReadAt")
    .lean();

  if (!memberships.length) return [];

  const conversationIds = memberships.map(m => m.conversationId);
  const lastReadMap = memberships.reduce<Record<string, Date>>((acc, m) => {
    acc[m.conversationId.toString()] = m.lastReadAt;
    return acc;
  }, {});

  const conversations = await Conversation.find({
    _id: { $in: conversationIds },
    "deletedFor.user": { $ne: userId },
  })
    .select("type lastMessageId lastMessageAt")
    .sort({ updatedAt: -1 })
    .skip(skip)
    .limit(limit)
    .lean();

  if (!conversations.length) return [];

  const [members, viewerVisible] = await Promise.all([
    ConversationMember.find({
      conversationId: { $in: conversations.map(row => row._id) },
      userId: { $ne: userId },
    })
      .select("conversationId userId")
      .populate("userId", "name username email avatar lastSeen privacySettings.showOnlineStatus")
      .lean(),
    viewerAllowsPresence(userId),
  ]);

  // Group members by conversationId (supports group chats)
  const memberMap = members.reduce<Record<string, any[]>>((acc, m) => {
    const key = m.conversationId.toString();
    if (!acc[key]) acc[key] = [];
    acc[key].push(toConversationParticipant(m.userId, viewerVisible));
    return acc;
  }, {});

  // Query 3: Count unread messages for each conversation
  const unreadCounts = await Promise.all(
    conversations.map(async (conv) => {
      const convId = conv._id.toString();
      const lastRead = lastReadMap[convId] || new Date(0);

      const count = await Message.countDocuments({
        conversationId: conv._id,
        createdAt: { $gt: lastRead },
        senderId: { $ne: userId }
      });

      return { convId, count };
    })
  );

  const unreadMap = unreadCounts.reduce<Record<string, number>>((acc, item) => {
    acc[item.convId] = item.count;
    return acc;
  }, {});

  const previews = await canonicalPreviews(conversations, userId);
  return conversations.map((conv) => ({
    conversationId: conv._id,
    type: conv.type,
    user: conv.type === "direct"
      ? memberMap[conv._id.toString()]?.[0] ?? null
      : memberMap[conv._id.toString()] ?? [],
    lastMessage: previews.get(String(conv._id)) ?? null,
    lastMessageId: previews.has(String(conv._id)) ? conv.lastMessageId : null,
    lastMessageAt: conv.lastMessageAt,
    unreadCount: unreadMap[conv._id.toString()] || 0
  }));
};

export const markAsReadService = async (conversationId: string, userId: string) => {
  const conversation = await requireConversationAccess(conversationId, userId);
  const updated = await ConversationMember.findOneAndUpdate(
    { conversationId: conversation._id, userId },
    { $set: { lastReadAt: new Date() } },
    { new: true }
  );
  if (!updated) throw new AppError("Conversation not found", 404);
  return updated;
};

export const deleteChatForUserService = async (conversationId: string, userId: string) => {
  const conversation = await requireConversationAccess(conversationId, userId);

  // $addToSet prevents duplicate entries
  await Conversation.findByIdAndUpdate(conversation._id, {
    $addToSet: {
      deletedFor: { user: userId, deletedAt: new Date() },
    },
  });

  return { success: true };
};

export const restoreChatForUsersService = async (conversationId: string) => {
  // Remove all users from deletedFor — chat is restored for everyone
  return await Conversation.findByIdAndUpdate(conversationId, {
    $set: { deletedFor: [] },
  });
};
