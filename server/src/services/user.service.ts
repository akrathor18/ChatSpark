import cloudinary from "../config/cloudinary.js";
import { User } from "../models/user.model.js";
import mongoose from "mongoose";
import { Message } from "../models/message.model.js";
import { Conversation } from "../models/conversations.model.js";
import { ConversationMember } from "../models/conversationMembers.model.js";
import { AppError } from "../utils/AppError.js";
import bcrypt from "bcryptjs";
import * as usernameValidation from "./usernameValidation.service.js";
import {
    normalizeUsername,
} from "../utils/username.js";

export const searchUsers = async (query: string, currentUserId: string) => {
    if (!query) return [];

    const normalizedQuery = query.trim().toLowerCase();

    // Get the current user's blocked list
    const currentUser = await User.findById(currentUserId).select("blockedUsers").lean();
    const myBlockedIds = currentUser?.blockedUsers?.map((id: any) => id.toString()) || [];

    // Combine exclusions: exclude self + users I've blocked
    const excludeIds = [currentUserId, ...myBlockedIds];

    const users = await User.find({
        _id: { $nin: excludeIds },
        // Also exclude users who have blocked me
        blockedUsers: { $ne: currentUserId },
        $or: [
            { username: { $regex: `^${normalizedQuery}`, $options: "i" } },
            { name: { $regex: `^${normalizedQuery}`, $options: "i" } },
        ]
    })
        .select("_id username name avatar")
        .limit(10);

    return users;
};

export const getUserProfile = async (userId: string) => {
    const user = await User.findById(userId).select("_id username name email avatar avatarId bio createdAt updatedAt privacySettings notificationSettings");
    return user;
}

export const checkUsernameAvailabilityService = async (username: string, currentUserId?: string) => {
    const result = await usernameValidation.validateUsername(username, currentUserId);
    
    return {
        available: result.available && result.valid,
        message: result.message,
        valid: result.valid
    };
};

export const updateUsernameService = async (
    userId: string,
    username: string
) => {
    const user = await User.findById(userId);

    if (!user) {
        throw new AppError("User not found", 404);
    }


    if (user.username === username.toLowerCase()) {
        return user;
    }

    const result = await usernameValidation.validateUsername(username, userId);

    if (!result.valid) {
        throw new AppError(result.message ?? "Invalid username", 400);
    }

    if (user.username) {
        user.previousUsernames.push(user.username);
    }

    user.username = username.toLowerCase();
    user.normalizedUsername = result.normalized!;

    await user.save();

    return user;
};
export const uploadProfilePic = async ({ userId, file }: { userId: string, file: File & { filename: string; path: string } }) => {
    if (!file) {
        return { error: "No file uploaded" };
    }

    const user = await User.findById(userId);
    if (!user) return { notFound: true };

    // Delete old image from Cloudinary
    if (user.avatarId) {
        try {
            await cloudinary.uploader.destroy(user.avatarId);
        } catch {          // 👈 fix the unknown type error
            console.warn("Profile image cleanup failed");
        }
    }

    // ✅ multer-storage-cloudinary puts the URL in file.path
    // ✅ and the public_id in file.filename
    user.avatar = file.path;
    user.avatarId = file.filename;

    await user.save();

    return {
        avatar: user.avatar,
        avatarId: user.avatarId,
    };
};

export const removeProfilePic = async (userId: string) => {
    const user = await User.findById(userId);
    if (!user) return { notFound: true };

    // Delete image from Cloudinary
    if (user.avatarId) {
        try {
            await cloudinary.uploader.destroy(user.avatarId);
        } catch {
            console.warn("Profile image cleanup failed");
        }
    }

    // Clear avatar fields in database
    user.avatar = undefined;
    user.avatarId = undefined;

    await user.save();

    return {
        success: true,
        message: "Profile picture removed successfully",
    };
};

export const updateNotificationSettings = async (userId: string, settings: any) => {
    const user = await User.findById(userId);
    if (!user) throw new AppError("User not found", 404);

    user.notificationSettings = {
        ...user.notificationSettings,
        ...settings
    };

    await user.save();
    return user.notificationSettings;
};

export const updatePrivacySettings = async (userId: string, settings: any) => {
    const user = await User.findById(userId);
    if (!user) throw new AppError("User not found", 404);

    user.privacySettings = {
        ...user.privacySettings,
        ...settings
    };

    await user.save();
    return user.privacySettings;
};

export const changePassword = async (userId: string, currentPassword: string, newPassword: string) => {
    const user = await User.findById(userId);
    if (!user) throw new AppError("User not found", 404);

    if (user.provider !== "local") {
        throw new AppError("Cannot change password for social login accounts", 400);
    }

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
        throw new AppError("Incorrect current password", 400);
    }

    user.password = newPassword;
    await user.save();

    return { success: true, message: "Password updated successfully" };
};

export const updateProfileService = async (userId: string, data: { name?: string; bio?: string }) => {
    const user = await User.findById(userId);
    if (!user) throw new AppError("User not found", 404);

    if (data.name) user.name = data.name;
    if (data.bio !== undefined) user.bio = data.bio;

    await user.save();
    return user;
};



export const deleteAccount = async (userId: string, onCommitted: () => void) => {
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        const user = await User.findById(userId).session(session);
        if (!user) {
            throw new AppError("User not found", 404);
        }

        // Delete avatar (external service, not transactional)
        if (user.avatarId) {
            try {
                await cloudinary.uploader.destroy(user.avatarId);
            } catch {
                console.warn("Profile image cleanup failed");
            }
        }

        // 1. Find all conversations the user is a member of
        const userConversations = await ConversationMember.find({ userId }).session(session);

        for (const memberRecord of userConversations) {
            const conversationId = memberRecord.conversationId;
            const conversation = await Conversation.findById(conversationId).session(session);

            if (conversation) {
                if (conversation.type === "direct") {
                    // Delete entire 1:1 conversation
                    await Conversation.findByIdAndDelete(conversationId).session(session);
                    await Message.deleteMany({ conversationId }).session(session);
                    await ConversationMember.deleteMany({ conversationId }).session(session);
                } else {
                    // Group chat: just remove the member mapping
                    await ConversationMember.deleteOne({ _id: memberRecord._id }).session(session);
                }
            }
        }

        // 2. Global Message cleanup: Delete all messages sent by this user (including in groups)
        await Message.deleteMany({ senderId: userId }).session(session);

        // 3. Delete user
        await User.findByIdAndDelete(userId).session(session);

        await session.commitTransaction();
    } catch (error) {
        await session.abortTransaction();
        throw error;
    } finally {
        await session.endSession().catch(() => console.error("Account deletion session cleanup failed"));
    }

    onCommitted();
    return { success: true, message: "Account deleted successfully" };
};

export const getUserByUsernameService = async (username: string) => {
    const user = await User.findOne({ username: username.toLowerCase() })
        .select("_id username name avatar bio isOnline lastSeen createdAt privacySettings.showOnlineStatus").lean();

    if (!user) {
        throw new AppError("User not found", 404);
    }

    return user;
};


export const getMe = async (userId: string) => {
    const user = await User.findById(userId).select("username email");

    if (!user) {
        throw new AppError("User not found", 404);
    }

    return {
        id: user._id,
        username: user.username,
        email: user.email,
        isOnboarded: Boolean(user.username && user.username.trim().length > 0),
    };
};
