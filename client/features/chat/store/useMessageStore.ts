import { captureSession, isCurrentSession, registerPrivateReset, type SessionScope } from "@/lib/session";
import { getApiErrorMessage, normalizeApiError } from "@/api/api-error";
import { create } from "zustand";
import { useConversationStore } from "./useConversationStore";
import * as messageService from "@/features/chat/services/message.service";
import { matchesPendingSubmission } from "../utils/messageSubmission";
import { invalidateOfflineSnapshot } from "../services/offlineSnapshot";

interface MessageState {
    messages: Record<string, any[]>;
    isLoading: boolean;
    history: Record<string, HistoryState>;
    cancelHistory: (conversationId?: string) => void;
    error: string | null;
    fetchMessages: (conversationId: string) => Promise<void>;
    recoverHistory: (conversationId: string, signal: AbortSignal) => Promise<void>;
    reconcilePending: (conversationId: string) => Promise<void>;
    invalidateHistories: (selected: string | null) => void;
    forgetHistory: (conversationId: string) => void;
    fetchOlderMessages: (conversationId: string) => Promise<void>;
    addMessage: (msg: any, confirmationOnly?: boolean) => boolean;
    updateMessage: (conversationId: string, messageId: string, updates: any) => void;
    markMessagesRead: (conversationId: string, messageIds: readonly string[]) => void;
    removeMessage: (conversationId: string, messageId: string) => void;
    confirmRemoval: (conversationId: string, messageId: string) => void;
    markAsUnsent: (conversationId: string, messageId: string, scope?: SessionScope | null) => void;
}

const MESSAGES_LIMIT = 50;
const MAX_OBSERVATIONS = 512;
export const INITIAL_HISTORY_INDEX = 100_000;

type HistoryState = {
    nextCursor: messageService.MessageCursor | null;
    hasMore: boolean;
    emptyConfirmed?: boolean;
    loading: "initial" | "older" | null;
    olderError: string | null;
    firstItemIndex: number;
    stale?: boolean;
};

const initialHistory: HistoryState = {
    nextCursor: null, hasMore: false, loading: null, olderError: null, firstItemIndex: INITIAL_HISTORY_INDEX,
};

type Observation = { patch?: Record<string, unknown>; added?: boolean; removed?: boolean };
type HistoryRequest = {
    controller: AbortController;
    observations: Map<string, Observation>;
    overflow: boolean;
};
let active: { id: string; request: HistoryRequest } | undefined;

// Also fence delayed live events for targets outside the loaded window.
const withdrawals = new Map<string, string>();
const removals = new Map<string, string>();
// After eviction, new live payloads require an authoritative read. The revision
// prevents a read crossing another eviction from repopulating the older state.
let evictionRevision = 0;
export function withdrawalEvictionRevision() { return evictionRevision; }

export function isObservedHidden(conversationId: string, id: string) {
    return withdrawals.get(id) === conversationId || removals.get(id) === conversationId;
}

function wasWithdrawn(conversationId: string, id: unknown) {
    return typeof id === "string" && withdrawals.get(id) === conversationId;
}
function redactWithdrawn(row: any, conversationId: string, observed?: Map<string, Observation>) {
    const terminal = (id: string) => wasWithdrawn(conversationId, id) || observed?.get(id)?.patch?.isUnsent === true;
    const id = row._id ?? row.id;
    const target = row.replyTo?._id ?? row.replyTo?.id;
    let result = row;
    if (target && (removals.get(String(target)) === conversationId || observed?.get(String(target))?.removed)) {
        result = { ...result, replyTo: null };
    }
    if (row.isUnsent || terminal(id)) result = { ...result, content: "", isUnsent: true };
    if (result.replyTo && target && (row.replyTo.isUnsent || terminal(target))) {
        result = { ...result, replyTo: { ...row.replyTo, content: "", isUnsent: true } };
    }
    return result;
}

function observe(id: string, messageId: string, update: Observation) {
    if (active?.id !== id || !/^[a-f0-9]{24}$/.test(messageId)) return;
    const request = active.request;
    const previous = request.observations.get(messageId);
    if (previous?.removed || request.overflow) return;
    if (!previous && request.observations.size >= MAX_OBSERVATIONS) {
        request.overflow = true;
        request.observations.clear();
        return;
    }
    request.observations.set(messageId, {
        ...previous, ...update, patch: { ...previous?.patch, ...update.patch, ...(previous?.patch?.isUnsent === true && { content: "", isUnsent: true }) },
    });
}

export const useMessageStore = create<MessageState>((set, get) => {
    async function loadHistory(id: string, older: boolean, recoverySignal?: AbortSignal, pendingOnly = false) {
        const scope = captureSession();
        const selected = () => useConversationStore.getState().selectedConversationId === id;
        if (!scope || !isCurrentSession(scope) || !id || !selected()) return;
        const history = get().history[id] ?? initialHistory;
        if (pendingOnly && active) return;
        if (active?.id === id && (older || history.loading === "initial") && !recoverySignal) return;
        const cursor = older ? history.nextCursor : undefined;
        if (older && (!history.hasMore || !cursor || history.stale)) return;

        get().cancelHistory();
        const request: HistoryRequest = { controller: new AbortController(), observations: new Map(), overflow: false };
        active = { id, request };
        const abort = () => request.controller.abort();
        recoverySignal?.addEventListener("abort", abort, { once: true });
        if (recoverySignal?.aborted) abort();
        const ownsRequest = () => isCurrentSession(scope) && selected() && active?.request === request &&
            !request.controller.signal.aborted;
        if (!pendingOnly) set(state => ({
            isLoading: !older,
            error: null,
            history: { ...state.history, [id]: { ...history, loading: older ? "older" : "initial", olderError: null } },
        }));
        try {
            const read = () => messageService.fetchMessages(id, {
                limit: MESSAGES_LIMIT, cursor: cursor ?? undefined, signal: request.controller.signal, scope,
            });
            let page = await read();
            if (!ownsRequest()) return;
            if (request.overflow && !recoverySignal && !pendingOnly) {
                request.observations.clear();
                request.overflow = false;
                page = await read();
                if (!ownsRequest()) return;
            }
            if (request.overflow) throw new Error("Chat changed while loading history. Please retry.");
            if (pendingOnly) {
                for (const row of page.messages) {
                    const observation = request.observations.get(row._id);
                    if (!observation?.removed && String(row.conversationId) === id) {
                        get().addMessage(redactWithdrawn({ ...row, ...observation?.patch }, id, request.observations), true);
                    }
                }
                return;
            }
            if (recoverySignal && page.messages.some(row => {
                const patch = request.observations.get(row._id)?.patch;
                return patch && patch.content !== undefined && patch.isUnsent !== true && patch.content !== (row as any).content;
            })) throw Error("An edit crossed the authoritative history read");
            set(state => {
                const current = state.messages[id] ?? [];
                const canonical = new Map<string, typeof current[number]>();
                const confirmed = new Map<string, typeof current[number]>();
                for (const row of page.messages) {
                    const observation = request.observations.get(row._id);
                    if (!observation?.removed && removals.get(row._id) !== id && !canonical.has(row._id)) {
                        const target = row.replyTo?._id ?? row.replyTo?.id;
                        const hiddenReply = target && (request.observations.get(String(target))?.removed || removals.get(String(target)) === id);
                        canonical.set(row._id, redactWithdrawn({ ...row, ...observation?.patch, ...(hiddenReply && { replyTo: null }) }, id, request.observations));
                        const pending = current.find(message => matchesPendingSubmission(message, row));
                        if (pending) confirmed.set(row._id, pending);
                    }
                }
                let rows: typeof current;
                let prepend = 0;
                if (older) {
                    for (const row of current) if (row._id) canonical.delete(row._id);
                    prepend = canonical.size;
                    rows = [...canonical.values(), ...current];
                } else {
                    for (const row of current) {
                        if (row._id && (request.observations.get(row._id)?.added || canonical.has(row._id))) {
                            const observation = request.observations.get(row._id);
                            if (!observation?.removed && removals.get(row._id) !== id) {
                                const fromServer = canonical.get(row._id);
                                canonical.set(row._id, redactWithdrawn({
                                    ...(fromServer ?? row),
                                    ...(row.tempId && { tempId: row.tempId }),
                                    ...(row.status === "read" && { status: "read" }),
                                    ...observation?.patch,
                                    ...(row.isUnsent && { isUnsent: true, content: "" }),
                                }, id, request.observations));
                            }
                        }
                    }
                    rows = [...canonical.values()].sort((a, b) =>
                        a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 :
                            a._id < b._id ? -1 : a._id > b._id ? 1 : 0);
                    rows.push(...current.filter(row => !row._id && row.tempId));
                }
                if (confirmed.size) {
                    const reconciled = new Set(confirmed.values());
                    rows = rows.filter(row => !reconciled.has(row)).map(row => {
                        const pending = confirmed.get(row._id);
                        return pending ? { ...row, tempId: pending.tempId } : row;
                    });
                }
                return {
                    messages: { ...state.messages, [id]: rows },
                    history: { ...state.history, [id]: {
                        nextCursor: page.nextCursor,
                        hasMore: page.hasMore,
                        emptyConfirmed: older ? false : page.messages.length === 0 && !page.hasMore,
                        olderError: null,
                        loading: null,
                        stale: false,
                        firstItemIndex: older ? history.firstItemIndex - prepend : INITIAL_HISTORY_INDEX,
                    } },
                };
            });
            if (ownsRequest() && !older) {
                const chat = useConversationStore.getState();
                const rows = get().messages[id] ?? [];
                for (const target of [chat.replyingTo, chat.editingMessage]) {
                    if (target?.conversationId === id && !rows.some(row => row._id === target.messageId && !row.isUnsent)) {
                        chat.invalidateComposer(id, target.messageId, scope);
                    }
                }
            }
        } catch (error) {
            if (!ownsRequest()) return;
            const failure = normalizeApiError(error);
            if (failure.kind === "cancelled") return;
            if (failure.status === 403 || failure.status === 404) invalidateOfflineSnapshot();
            if (pendingOnly) {
                if (failure.status === 403 || failure.status === 404) {
                    get().forgetHistory(id);
                    if (selected()) useConversationStore.getState().setSelectedConversationId(null);
                }
                return;
            }
            if (failure.status === 404) {
                set(state => {
                    const messages = { ...state.messages };
                    const historyByConversation = { ...state.history };
                    delete messages[id];
                    delete historyByConversation[id];
                    return { messages, history: historyByConversation, error: failure.message };
                });
            } else if (older) {
                set(state => ({ history: { ...state.history,
                    [id]: { ...state.history[id], olderError: getApiErrorMessage(failure) },
                } }));
            } else {
                set({ error: getApiErrorMessage(failure) });
            }
            if (recoverySignal) throw failure;
        } finally {
            recoverySignal?.removeEventListener("abort", abort);
            if (active?.request === request) {
                if (pendingOnly) active = undefined;
                else get().cancelHistory(id);
            }
        }
    }

    return {
        messages: {},
        isLoading: false,
        history: {},
        error: null,
        fetchMessages: id => loadHistory(id, false),
        recoverHistory: (id, signal) => loadHistory(id, false, signal),
        reconcilePending: id => loadHistory(id, false, undefined, true),
        invalidateHistories: () => {
            get().cancelHistory();
            set(state => ({ history: Object.fromEntries(Object.entries(state.history).map(([id, history]) =>
                [id, { ...history, stale: true }])) }));
        },
        forgetHistory: id => {
            invalidateOfflineSnapshot();
            get().cancelHistory(id);
            set(state => {
                const messages = { ...state.messages }, history = { ...state.history };
                delete messages[id]; delete history[id];
                return { messages, history };
            });
        },
        fetchOlderMessages: id => loadHistory(id, true),
        cancelHistory: (conversationId) => {
            if (!active || (conversationId && active.id !== conversationId)) return;
            const { id, request } = active;
            active = undefined;
            request.observations.clear();
            request.controller.abort();
            set(state => ({
                isLoading: false,
                history: state.history[id]
                    ? { ...state.history, [id]: { ...state.history[id], loading: null } }
                    : state.history,
            }));
        },

        addMessage: (msg: any, confirmationOnly = false) => {
            let added = false;
            set((state) => {
                const conversationId = msg.conversationId?.toString();
                if (!conversationId) return state;
                if (msg._id && removals.get(String(msg._id)) === conversationId) return state;

                const conversationMessages = state.messages[conversationId] || [];

                msg = redactWithdrawn(msg, conversationId);

                const optimisticIndex = conversationMessages.findIndex(row => matchesPendingSubmission(row, msg));

                if (optimisticIndex !== -1) {
                    const existing = conversationMessages.find(row => row._id && String(row._id) === String(msg._id));
                    observe(conversationId, String(msg._id), { added: true });
                    const updatedMessages = [...conversationMessages];
                    updatedMessages[optimisticIndex] = redactWithdrawn({
                        ...updatedMessages[optimisticIndex],
                        ...msg,
                        ...existing,
                        ...(msg.clientMessageId && { clientMessageId: msg.clientMessageId }),
                        tempId: updatedMessages[optimisticIndex].tempId,
                        status: existing?.status ?? msg.status ?? "sent",
                    }, conversationId);
                    added = true;
                    return {
                        messages: {
                            ...state.messages,
                            [conversationId]: updatedMessages.filter((row, index) => index === optimisticIndex || !row._id || String(row._id) !== String(msg._id))
                        }
                    };
                }

                if (confirmationOnly) return state;
                const newId = msg._id?.toString() || msg.id?.toString();
                const isDuplicate = newId && conversationMessages.some(
                    (m) => (m._id?.toString() || m.id?.toString()) === newId
                );

                if (isDuplicate) return state;
                if (msg._id) observe(conversationId, String(msg._id), { added: true });

                added = true;
                return {
                    messages: {
                        ...state.messages,
                        [conversationId]: [...conversationMessages, msg]
                    }
                };
            });
            return added;
        },

        updateMessage: (conversationIdInput, messageId, updates) =>
            set((state) => {
                const conversationId = conversationIdInput?.toString();
                if (!conversationId) return state;

                if (updates.content !== undefined) invalidateOfflineSnapshot();
                observe(conversationId, String(messageId), { patch: updates });
                const conversationMessages = state.messages[conversationId] || [];
                const updatedMessages = conversationMessages.map((m) => {
                    const targetId = m._id?.toString() || m.id?.toString() || m.tempId;
                    const matchId = messageId?.toString();

                    if (targetId === matchId || m.tempId === matchId) {
                        return redactWithdrawn({ ...m, ...updates, ...(m.status === "read" && { status: "read" }), ...(m.isUnsent && { isUnsent: true }) }, conversationId);
                    }
                    return m;
                });

                return {
                    messages: {
                        ...state.messages,
                        [conversationId]: updatedMessages
                    }
                };
            }),

        markMessagesRead: (conversationId, messageIds) => {
            if (!conversationId || !messageIds.length) return;
            const ids = new Set(messageIds.filter(id => typeof id === "string" && id.length > 0));
            if (!ids.size) return;
            for (const id of ids) {
                observe(conversationId, id, { patch: { status: "read" } });
            }
            set(state => {
                const rows = state.messages[conversationId];
                if (!rows?.length) return state;
                let changed = false;
                const updated = rows.map(row => {
                    const id = row._id?.toString() || row.id?.toString() || row.tempId;
                    if (row.status === "read" || (!ids.has(id) && !ids.has(row.tempId))) return row;
                    changed = true;
                    return redactWithdrawn({ ...row, status: "read" }, conversationId);
                });
                return changed ? { messages: { ...state.messages, [conversationId]: updated } } : state;
            });
        },

        removeMessage: (conversationIdInput, messageId) =>
            set((state) => {
                const conversationId = conversationIdInput?.toString();
                if (!conversationId) return state;

                observe(conversationId, String(messageId), { removed: true });
                const conversationMessages = state.messages[conversationId] || [];
                const filtered = conversationMessages.filter((m) => {
                    const targetId = m._id?.toString() || m.id?.toString() || m.tempId;
                    return targetId !== messageId?.toString();
                }).map(row => {
                    if (String(row.replyTo?._id ?? row.replyTo?.id) !== messageId) return row;
                    return { ...row, replyTo: null };
                });

                return {
                    messages: {
                        ...state.messages,
                        [conversationId]: filtered
                    }
                };
            }),

        confirmRemoval: (id, messageId) => {
            invalidateOfflineSnapshot();
            removals.set(messageId, id);
            if (removals.size > MAX_OBSERVATIONS) {
                removals.delete(removals.keys().next().value!);
                evictionRevision++;
            }
            get().removeMessage(id, messageId);
            useConversationStore.getState().invalidatePreview(id, messageId);
        },

        markAsUnsent: (conversationIdInput, messageId, scope = captureSession()) =>
            set((state) => {
                const conversationId = conversationIdInput?.toString();
                if (!conversationId || !isCurrentSession(scope)) return state;

                invalidateOfflineSnapshot();
                withdrawals.set(messageId, conversationId);
                if (withdrawals.size > MAX_OBSERVATIONS) {
                    withdrawals.delete(withdrawals.keys().next().value!);
                    evictionRevision++;
                }
                observe(conversationId, messageId, { patch: { content: "", isUnsent: true } });
                const updatedMessages = (state.messages[conversationId] || []).map(row => redactWithdrawn(row, conversationId));
                useConversationStore.getState().invalidatePreview(conversationId, messageId);
                return {
                    messages: {
                        ...state.messages,
                        [conversationId]: updatedMessages
                    }
                };
            }),
    };
});
useConversationStore.subscribe((state, previous) => {
    if (state.selectedConversationId !== previous.selectedConversationId) useMessageStore.getState().cancelHistory();
});
registerPrivateReset(() => {
    evictionRevision = 0;
    withdrawals.clear();
    removals.clear();
    useMessageStore.getState().cancelHistory();
    useMessageStore.setState(useMessageStore.getInitialState(), true);
});
