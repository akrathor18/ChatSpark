import { captureSession, isCurrentSession, registerPrivateReset, type SessionScope } from "@/lib/session";
import { getApiErrorMessage, normalizeApiError } from "@/api/api-error";
import { create } from "zustand";
import * as conversationService from "@/features/chat/services/conversation.service";
import * as profileService from "@/features/profile/services/profile.service";
import { invalidateOfflineSnapshot } from "../services/offlineSnapshot";

export type ComposerTarget = { conversationId: string; messageId: string };

interface ConversationState {
    conversations: any[];
    selectedConversationId: string | null;
    selectedConversationUser: any | null;
    isLoading: boolean;
    error: string | null;
    deleteIssues: Record<string, string>;
    userStatus: {
        [userId: string]: {
            online: boolean;
            lastSeen?: string;
        };
    };
    typingUsers: {
        [conversationId: string]: {
            [userId: string]: boolean;
        };
    }
    blockedByMe: string[];       // user IDs I have blocked
    blockedMe: string[];         // user IDs who blocked me
    replyingTo: ComposerTarget | null;
    editingMessage: ComposerTarget | null;
    invalidateComposer: (conversationId: string, messageId: string, scope?: SessionScope | null) => void;
    invalidatePreview: (conversationId: string, messageId: string) => void;
    fetchConversations: () => Promise<void>;
    recoverConversations: (signal: AbortSignal) => Promise<void>;
    applyDescriptor: (id: string, row: any) => void;
    createConversation: (userId: string) => Promise<any>;
    setSelectedConversationId: (id: string | null) => void;
    markAsRead: (id: string) => Promise<void>;
    updateConversationFromMessage: (message: any, coordinated?: boolean) => void;
    deleteChatForUser: (conversationId: string) => Promise<void>;
    resetOnlineUsers: () => void;
    setUserOnline: (userId: string, isOnline: boolean, lastSeen?: string) => void;
    setTyping: (conversationId: string, userId: string, isTyping: boolean) => void;
    resetTyping: () => void;
    blockUser: (targetId: string) => Promise<void>;
    unblockUser: (targetId: string) => Promise<void>;
    fetchBlockedUsers: () => Promise<void>;
    addBlockedByMe: (targetId: string) => void;
    removeBlockedByMe: (targetId: string) => void;
    addBlockedMe: (targetId: string) => void;
    removeBlockedMe: (targetId: string) => void;
    isUserBlocked: (userId: string) => boolean;
    setReplyingTo: (target: ComposerTarget | null) => void;
    setEditingMessage: (target: ComposerTarget | null) => void;
}

let listRevision = 0;
let listRead: number | undefined;
let presenceRevision = 0;
let pendingRefresh: { signal: AbortSignal; ids: Set<string> } | undefined;
type DeleteOperation = { controller: AbortController; revision: number; reconciling: boolean };
const deletions = new Map<string, DeleteOperation>();
let recoveryList: { observations: Map<string, any>; overflow: boolean } | undefined;

function invalidateListRead() {
    listRevision++;
    if (listRead !== undefined) {
        listRead = undefined;
        useConversationStore.setState({ isLoading: false });
    }
}

// A list read overlapping deletion reconciliation must not erase a live update.
// An invalidated explicit refresh leaves the deletion issue available to retry.
function invalidateOverlappingList() {
    if (listRead !== undefined && (deletions.size || Object.keys(useConversationStore.getState().deleteIssues).length)) {
        invalidateListRead();
    }
}

function conversationRows(response: any): any[] {
    const rows = Array.isArray(response) ? response : response?.data;
    if (!Array.isArray(rows)) throw new Error("Invalid conversation list response");
    return rows;
}

// Reinsert only the affected row, using the authorized page order relative to
// surviving neighbors. Unrelated rows may have received newer live updates.
function reconcileDeletedRow(current: any[], rows: any[], id: string) {
    const retained = current.filter(row => String(row.conversationId) !== id);
    const index = rows.findIndex(row => String(row.conversationId) === id);
    if (index < 0) return retained;
    const positions = new Map(retained.map((row, position) => [String(row.conversationId), position]));
    const next = rows.slice(index + 1).map(row => positions.get(String(row.conversationId))).find(position => position !== undefined) ?? -1;
    const previous = rows.slice(0, index).reverse().map(row => positions.get(String(row.conversationId))).find(position => position !== undefined) ?? -1;
    const position = Math.max(previous + 1, next < 0 ? (previous < 0 ? Math.min(index, retained.length) : previous + 1) : next);
    return [...retained.slice(0, position), rows[index], ...retained.slice(position)];
}

// Every returned participant is authoritative for lastSeen, including omission.
function reconcilePresence(state: ConversationState, rows: any[]) {
    presenceRevision++;
    const userStatus = { ...state.userStatus };
    let selectedConversationUser = state.selectedConversationUser;
    const timestamps = new Map<string, string | undefined>();
    for (const row of rows) {
        for (const participant of Array.isArray(row.user) ? row.user : [row.user]) {
            if (!participant?._id) continue;
            const id = String(participant._id);
            const lastSeen = participant.lastSeen ?? undefined;
            timestamps.set(id, lastSeen);
            if (userStatus[id]) userStatus[id] = { ...userStatus[id], lastSeen };
            if (String(selectedConversationUser?.user?.id) === id) {
                selectedConversationUser = { ...selectedConversationUser,
                    user: { ...selectedConversationUser.user, lastSeen } };
            }
        }
    }
    const refreshParticipant = (participant: any) => {
        const id = String(participant?._id);
        if (!timestamps.has(id) || participant.lastSeen === timestamps.get(id)) return participant;
        return { ...participant, lastSeen: timestamps.get(id) };
    };
    const conversations = state.conversations.map(row => {
        if (Array.isArray(row.user)) {
            const users = row.user.map(refreshParticipant);
            return users.every((user: any, index: number) => user === row.user[index]) ? row : { ...row, user: users };
        }
        const user = refreshParticipant(row.user);
        return user === row.user ? row : { ...row, user };
    });
    return { userStatus, selectedConversationUser, conversations };
}
export const useConversationStore = create<ConversationState>((set, get) => ({
    conversations: [],
    selectedConversationId: null,
    selectedConversationUser: null,
    isLoading: false,
    error: null,
    deleteIssues: {},
    userStatus: {},
    typingUsers: {},
    blockedByMe: [],
    blockedMe: [],
    replyingTo: null,
    editingMessage: null,

    invalidateComposer: (conversationId, messageId, scope = captureSession()) => {
        if (!isCurrentSession(scope)) return;
        const matches = (target: ComposerTarget | null) =>
            target?.conversationId === conversationId && target.messageId === messageId;
        const { replyingTo, editingMessage } = get();
        if (matches(replyingTo) || matches(editingMessage)) {
            set({ replyingTo: matches(replyingTo) ? null : replyingTo,
                editingMessage: matches(editingMessage) ? null : editingMessage });
        }
    },

    invalidatePreview: (id, target) => {
        const scope = captureSession();
        if (!scope || !isCurrentSession(scope)) return;
        get().invalidateComposer(id, target, scope);
        const deletion = deletions.get(id);
        if (deletion) deletion.revision++;
        if (recoveryList) {
            listRevision++;
            set(state => ({ conversations: state.conversations.map(row => row.conversationId === id &&
                (!row.lastMessageId || row.lastMessageId === target) ? { ...row, lastMessage: null } : row) }));
            return;
        }
        const state = get();
        const row = state.conversations.find(c => c.conversationId === id);
        if (!row && !state.isLoading) return;
        const unrelated = Boolean(row?.lastMessageId && row.lastMessageId !== target);
        if (unrelated && !state.isLoading) return;
        listRevision++;
        if (!unrelated) set({ conversations: state.conversations.map(c => c.conversationId === id ? { ...c, lastMessage: null } : c) });
        if (row?.lastMessageId === target && !state.isLoading) return;
        if (pendingRefresh?.signal === scope.signal) {
            pendingRefresh.ids.add(id);
            return;
        }
        const batch = { signal: scope.signal, ids: new Set([id]) };
        pendingRefresh = batch;
        queueMicrotask(async () => {
            if (pendingRefresh !== batch) return;
            pendingRefresh = undefined;
            if (!isCurrentSession(scope)) return;
            try {
                if (get().isLoading) {
                    await get().fetchConversations();
                    return;
                }
                const revision = listRevision;
                const response = await conversationService.fetchConversations("");
                if (!isCurrentSession(scope) || revision !== listRevision) return;
                const rows = Array.isArray(response) ? response : response?.data;
                if (!Array.isArray(rows)) return;
                const previews = new Map(rows.map(row => [row.conversationId, row.lastMessage]));
                set(state => {
                    const presence = reconcilePresence(state, rows);
                    return { ...presence, conversations: presence.conversations.map(conv => {
                        if (!batch.ids.has(conv.conversationId) || conv.lastMessage !== null ||
                            !previews.has(conv.conversationId)) return conv;
                        return { ...conv, lastMessage: previews.get(conv.conversationId) };
                    }) };
                });
            } catch { /* Keep an uncertain preview suppressed until a successful read. */ }
        });
    },

    fetchConversations: async () => {
        if (recoveryList) return;
        const scope = captureSession();
        if (!isCurrentSession(scope)) return;
        const revision = listRead = ++listRevision;
        try {
            set({ isLoading: true, error: null });

            const res: any = await conversationService.fetchConversations("");
            if (!isCurrentSession(scope) || revision !== listRevision) return;
            
            // Handle both { data: [...] } and raw [...]
            const conversationList = conversationRows(res).filter(row => !deletions.has(String(row.conversationId)));

            set(state => ({
                ...reconcilePresence(state, conversationList),
                conversations: conversationList,
                isLoading: false,
                deleteIssues: Object.fromEntries(Object.entries(state.deleteIssues).filter(([id]) => deletions.has(id))),
            }));

        } catch (error) {
            if (!isCurrentSession(scope) || revision !== listRevision) return;
            console.error("ConversationStore: fetchConversations error", error);
            set({ isLoading: false, error: getApiErrorMessage(error) });
            throw error;
        } finally {
            if (listRead === revision) listRead = undefined;
        }
    },

    recoverConversations: async signal => {
        const scope = captureSession();
        if (!isCurrentSession(scope) || signal.aborted) throw Error("Recovery cancelled");
        const request = { observations: new Map<string, any>(), overflow: false };
        recoveryList = request;
        const revision = ++listRevision;
        const owns = () => isCurrentSession(scope) && !signal.aborted && recoveryList === request;
        try {
            const rows = conversationRows(await conversationService.fetchConversations("", signal));
            if (!owns() || revision !== listRevision || request.overflow) throw Error("Conversation list changed during recovery");
            const state = get();
            const presence = reconcilePresence(state, rows);
            const canonical = rows.filter(row => !deletions.has(String(row.conversationId)));
            for (const message of request.observations.values()) {
                const id = String(message.conversationId);
                if (deletions.has(id)) continue;
                const index = canonical.findIndex(row => String(row.conversationId) === id);
                const retained = presence.conversations.find(row => String(row.conversationId) === id);
                if (index < 0) {
                    throw Error("Conversation outside authoritative page requires another read");
                }
                const row = canonical[index];
                const newer = !row.lastMessageAt || String(message.createdAt) > String(row.lastMessageAt) ||
                    (message.createdAt === row.lastMessageAt && String(message._id ?? "") > String(row.lastMessageId ?? ""));
                if (newer && message._id !== row.lastMessageId) {
                    canonical.splice(index, 1);
                    canonical.unshift({ ...row, lastMessageId: message._id, lastMessage: message.isUnsent ? null : message.content,
                        lastMessageAt: message.createdAt, unreadCount: Math.max(row.unreadCount ?? 0, retained?.unreadCount ?? 0) });
                }
            }
            set({ ...presence, conversations: canonical.slice(0, 20), isLoading: false, error: null,
                deleteIssues: Object.fromEntries(Object.entries(state.deleteIssues).filter(([id]) => deletions.has(id))) });
        } finally {
            if (recoveryList === request) recoveryList = undefined;
        }
    },

    applyDescriptor: (id, row) => {
        if (get().selectedConversationId !== id || row.conversationId !== id) return;
        set(state => {
            const presence = reconcilePresence(state, [row]);
            const peer = Array.isArray(row.user) ? row.user[0] : row.user;
            return { ...presence, selectedConversationUser: peer ? { user: { ...peer, id: peer._id } } : null };
        });
    },

    createConversation: async (userId) => {
        const scope = captureSession();
        if (!isCurrentSession(scope)) return;
        try {
            set({ isLoading: true, error: null });

            const res = await conversationService.createConversation(userId);
            if (!isCurrentSession(scope)) return;

            const newConv = res.data;

            const formattedConv = {
                conversationId:
                    newConv?.conversationId ||
                    newConv?.conversation?._id ||
                    newConv?._id,
                type: "direct",
                user: newConv?.user || null,
                lastMessage: null,
                lastMessageAt: null,
                unreadCount: 0
            };

            invalidateOverlappingList();
            set(state => {
                const presence = reconcilePresence(state, [formattedConv]);
                return { ...presence, conversations: [formattedConv, ...presence.conversations], isLoading: false };
            });

            return newConv;
        } catch (error) {
            if (!isCurrentSession(scope)) return;
            console.log(error);
            set({ isLoading: false, error: getApiErrorMessage(error) });
            throw error;
        }
    },

    setSelectedConversationId: (id: string | null) => {
        const { conversations, userStatus, selectedConversationId } = get();
        const composer = selectedConversationId !== id ? { replyingTo: null, editingMessage: null } : {};
        if (!id) {
            set({ selectedConversationId: null, selectedConversationUser: null, replyingTo: null, editingMessage: null });
            return;
        }

        const selectedConv = conversations.find(
            (conv: any) => conv.conversationId?.toString() === id.toString()
        );

        set({ selectedConversationId: id, ...composer });

        if (selectedConv && selectedConv.user) {
            set({
                selectedConversationUser: {
                    user: {
                        id: selectedConv.user._id,
                        name: selectedConv.user.name,
                        username: selectedConv.user.username,
                        email: selectedConv.user.email,
                        avatar: selectedConv.user.avatar || "",
                        isOnline: userStatus[selectedConv.user._id.toString()]?.online || false,
                        lastSeen: userStatus[selectedConv.user._id.toString()]?.lastSeen || selectedConv.user.lastSeen,
                    },
                },
            });

            // Mark as read when selected
            get().markAsRead(id);
        } else {
            set({ selectedConversationUser: null });
        }
    },

    markAsRead: async (id: string) => {
        const scope = captureSession();
        if (!isCurrentSession(scope)) return;
        try {
            // Optimistic update
            invalidateOverlappingList();
            set((state) => ({
                conversations: state.conversations.map((c) =>
                    c.conversationId?.toString() === id.toString()
                        ? { ...c, unreadCount: 0 }
                        : c
                ),
            }));

            await conversationService.markAsRead(id);
            if (!isCurrentSession(scope)) return;
        } catch (error) {
            if (!isCurrentSession(scope)) return;
            console.error("Failed to mark as read:", error);
        }
    },

    deleteChatForUser: async (conversationId: string) => {
        const scope = captureSession();
        if (!scope || !isCurrentSession(scope)) return;
        const previous = deletions.get(conversationId);
        if (previous && !previous.reconciling) return;
        invalidateOfflineSnapshot();
        previous?.controller.abort();
        const operation: DeleteOperation = { controller: new AbortController(), revision: 0, reconciling: false };
        deletions.set(conversationId, operation);
        const owns = () => isCurrentSession(scope) && deletions.get(conversationId) === operation && !operation.controller.signal.aborted;
        const { selectedConversationId } = get();
        invalidateListRead();
        set({
            conversations: get().conversations.filter(
                (c) => c.conversationId?.toString() !== conversationId.toString()
            ),
            // Clear selection if the deleted chat was selected
            ...(selectedConversationId?.toString() === conversationId.toString()
                ? { selectedConversationId: null, selectedConversationUser: null, replyingTo: null, editingMessage: null }
                : {}),
        });

        try {
            await conversationService.deleteChatForUser(conversationId);
            if (!owns()) return;
            invalidateListRead();
            set(state => {
                const issues = { ...state.deleteIssues };
                delete issues[conversationId];
                return { deleteIssues: issues, conversations: state.conversations.filter(row => String(row.conversationId) !== conversationId) };
            });
        } catch (error) {
            if (!owns()) return;
            const failure = normalizeApiError(error);
            const rejected = failure.status !== undefined && [400, 401, 403, 404, 405, 409, 422, 429].includes(failure.status);
            const notice = rejected ? "Chat deletion was rejected." : "Chat deletion outcome is unconfirmed.";
            operation.reconciling = true;
            try {
                // One replacement read is allowed if an observation invalidates
                // the first. Never retry the mutation or commit the historical row.
                for (let attempt = 0; attempt < 2; attempt++) {
                    const revision = operation.revision;
                    const authority = listRevision;
                    const presence = presenceRevision;
                    const overlappingList = listRead;
                    const rows = conversationRows(await conversationService.fetchConversations("", operation.controller.signal));
                    if (!owns()) return;
                    if (revision !== operation.revision || authority !== listRevision || presence !== presenceRevision ||
                        overlappingList !== undefined || listRead !== undefined) continue;
                    invalidateListRead();
                    set(state => {
                        const row = rows.find(item => String(item.conversationId) === conversationId);
                        const presence = reconcilePresence(state, row ? [row] : []);
                        return { ...presence, conversations: reconcileDeletedRow(presence.conversations, rows, conversationId),
                            deleteIssues: { ...state.deleteIssues, [conversationId]: `${notice} Conversation list refreshed.` } };
                    });
                    return;
                }
                throw new Error("Conversation changed during reconciliation");
            } catch {
                if (!owns()) return;
                invalidateListRead();
                set(state => ({ deleteIssues: { ...state.deleteIssues, [conversationId]: `${notice} Unable to refresh conversations. Refresh to reconcile.` } }));
            }
        } finally {
            if (owns()) {
                invalidateOfflineSnapshot();
                deletions.delete(conversationId);
            }
        }
    },

    updateConversationFromMessage: (message: any, coordinated = false) => {
        if (recoveryList) {
            const key = String(message._id ?? message.tempId ?? "");
            if (!recoveryList.observations.has(key) && recoveryList.observations.size >= 512) {
                recoveryList.overflow = true;
                recoveryList.observations.clear();
            } else if (!recoveryList.overflow) recoveryList.observations.set(key, message);
        }
        const deletion = deletions.get(String(message.conversationId));
        if (deletion) {
            deletion.revision++;
            return;
        }
        const { conversations, selectedConversationId, fetchConversations, markAsRead } = get();

        const convIndex = conversations.findIndex(
            (c: any) => c.conversationId?.toString() === message.conversationId?.toString()
        );

        const isCurrentChat = selectedConversationId?.toString() === message.conversationId?.toString();

        if (convIndex !== -1) {
            invalidateOverlappingList();
            const updatedConversations = [...conversations];
            const conversation = updatedConversations[convIndex];
            if (message._id && conversation.lastMessageId === message._id) return;
            if (message.createdAt && conversation.lastMessageAt && message.createdAt < conversation.lastMessageAt) return;

            const updatedConv = {
                ...conversation,
                lastMessageId: message._id ?? null,
                lastMessage: message.isUnsent ? null : message.content,
                lastMessageAt: message.createdAt || new Date().toISOString(),
                unreadCount: isCurrentChat ? 0 : (conversation.unreadCount || 0) + 1,
            };

            // Remove and push to top
            updatedConversations.splice(convIndex, 1);
            set({
                conversations: [updatedConv, ...updatedConversations]
            });

            // If it's the current chat, make sure the backend knows it's read
            if (isCurrentChat && !coordinated) {
                markAsRead(message.conversationId);
            }
        } else {
            // New conversation or not in list - refresh
            if (!recoveryList && !coordinated) void fetchConversations().catch(() => {});
        }
    },

    setUserOnline: (userId, isOnline, lastSeen) => {
        const id = userId.toString();
        set((state) => ({
            userStatus: {
                ...state.userStatus,
                [id]: {
                    online: isOnline,
                    lastSeen,
                },
            },
        }));
    },

    resetOnlineUsers: () => {
        set({ userStatus: {} });
    },
    setTyping: (conversationId, userId, isTyping) => {
        set((state) => {
            const current = state.typingUsers[conversationId] || {};

            if (!isTyping) {
                const { [userId]: _, ...rest } = current;

                return {
                    typingUsers: {
                        ...state.typingUsers,
                        [conversationId]: rest,
                    },
                };
            }

            return {
                typingUsers: {
                    ...state.typingUsers,
                    [conversationId]: {
                        ...current,
                        [userId]: true,
                    },
                },
            };
        });
    },

    resetTyping: () => {
        set({ typingUsers: {} });
    },

    blockUser: async (targetId: string) => {
        const scope = captureSession();
        if (!isCurrentSession(scope)) return;
        // Optimistic update
        invalidateOfflineSnapshot();
        const backup = [...get().blockedByMe];
        set((state) => ({
            blockedByMe: [...state.blockedByMe, targetId],
        }));

        try {
            await profileService.blockUser(targetId);
            if (!isCurrentSession(scope)) return;
        } catch (error) {
            if (!isCurrentSession(scope)) return;
            console.error("Failed to block user:", error);
            set({ blockedByMe: backup });
            throw error;
        }
    },

    unblockUser: async (targetId: string) => {
        const scope = captureSession();
        if (!isCurrentSession(scope)) return;
        // Optimistic update
        const backup = [...get().blockedByMe];
        set((state) => ({
            blockedByMe: state.blockedByMe.filter((id) => id !== targetId),
        }));

        try {
            await profileService.unblockUser(targetId);
            if (!isCurrentSession(scope)) return;
        } catch (error) {
            if (!isCurrentSession(scope)) return;
            console.error("Failed to unblock user:", error);
            set({ blockedByMe: backup });
            throw error;
        }
    },

    fetchBlockedUsers: async () => {
        const scope = captureSession();
        if (!isCurrentSession(scope)) return;
        try {
            const res: any = await profileService.getBlockedUsers();
            if (!isCurrentSession(scope)) return;
            const blockedIds = Array.isArray(res)
                ? res.map((u: any) => u._id?.toString())
                : [];
            set({ blockedByMe: blockedIds });
        } catch (error) {
            if (!isCurrentSession(scope)) return;
            console.error("Failed to fetch blocked users:", error);
        }
    },

    addBlockedByMe: (targetId: string) => {
        set((state) => ({
            blockedByMe: state.blockedByMe.includes(targetId)
                ? state.blockedByMe
                : [...state.blockedByMe, targetId],
        }));
    },

    removeBlockedByMe: (targetId: string) => {
        set((state) => ({
            blockedByMe: state.blockedByMe.filter((id) => id !== targetId),
        }));
    },

    addBlockedMe: (targetId: string) => {
        set((state) => ({
            blockedMe: state.blockedMe.includes(targetId)
                ? state.blockedMe
                : [...state.blockedMe, targetId],
        }));
    },

    removeBlockedMe: (targetId: string) => {
        set((state) => ({
            blockedMe: state.blockedMe.filter((id) => id !== targetId),
        }));
    },

    isUserBlocked: (userId: string) => {
        const { blockedByMe, blockedMe } = get();
        return blockedByMe.includes(userId) || blockedMe.includes(userId);
    },

    setReplyingTo: (target) => {
        if (!isCurrentSession(captureSession()) || (target && (target.conversationId !== get().selectedConversationId ||
            !/^[a-f0-9]{24}$/.test(target.messageId)))) return;
        set({ replyingTo: target });
    },

    setEditingMessage: (target) => {
        if (!isCurrentSession(captureSession()) || (target && (target.conversationId !== get().selectedConversationId ||
            !/^[a-f0-9]{24}$/.test(target.messageId)))) return;
        set({ editingMessage: target });
    },
}));
registerPrivateReset(() => {
    for (const operation of deletions.values()) operation.controller.abort();
    deletions.clear();
    listRead = undefined;
    pendingRefresh = undefined;
    recoveryList = undefined;
    listRevision++;
    presenceRevision++;
    useConversationStore.setState(useConversationStore.getInitialState(), true);
});
