import type { IUser } from "../models/user.model.js";

import { presenceEnabled } from "./presencePrivacy.js";

export function toPrivacySettings(settings: IUser["privacySettings"] | undefined) {
    return settings && {
        showOnlineStatus: settings.showOnlineStatus,
        readReceipts: settings.readReceipts,
    };
}

export function toNotificationSettings(settings: IUser["notificationSettings"] | undefined) {
    return settings && {
        notifications: settings.notifications,
        emailNotifications: settings.emailNotifications,
    };
}

export function toAccountDto(user: IUser | null) {
    if (!user) return null;
    return {
        _id: user._id,
        username: user.username,
        name: user.name,
        email: user.email,
        avatar: user.avatar,
        avatarId: user.avatarId,
        bio: user.bio,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        privacySettings: toPrivacySettings(user.privacySettings),
        notificationSettings: toNotificationSettings(user.notificationSettings),
    };
}

export function toUserSummary(user: unknown) {
    if (!user) return null;
    const { _id, username, name, avatar } = user as Partial<IUser>;
    return { _id, username, name, avatar };
}

export function toConversationParticipant(user: unknown, viewerAllowsPresence = false) {
    if (!user) return null;
    const { email, lastSeen, privacySettings } = user as Partial<IUser>;
    return { ...toUserSummary(user), email,
        ...(viewerAllowsPresence && presenceEnabled(privacySettings) && { lastSeen }) };
}

export function toPublicProfile(user: Pick<IUser, "_id" | "name" | "username" | "avatar" | "bio" | "isOnline" | "lastSeen" | "createdAt" | "privacySettings">) {
    const visible = presenceEnabled(user.privacySettings);
    return {
        ...toUserSummary(user),
        bio: user.bio,
        isOnline: visible && user.isOnline,
        ...(visible && { lastSeen: user.lastSeen }),
        createdAt: user.createdAt,
        privacySettings: {
            showOnlineStatus: visible,
        },
    };
}
