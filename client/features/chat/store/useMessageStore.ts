import { captureSession, isCurrentSession, registerPrivateReset, type SessionScope } from "@/lib/session";
import { getApiErrorMessage, normalizeApiError } from "@/api/api-error";
import { create } from "zustand";
import { useConversationStore } from "./useConversationStore";
import * as messageService from "@/features/chat/services/message.service";

interface MessageState {
    messages: Record<string, any[]>;
    isLoading: boolean;
    history: Record<string, HistoryState>;
    cancelHistory: (conversationId?: string) => void;
    error: string | null;
    fetchMessages: (conversationId: string) => Promise<void>;
    fetchOlderMessages: (conversationId: string) => Promise<void>;
    addMessage: (msg: any) => void;
    updateMessage: (conversationId: string, messageId: string, updates: any) => void;
    removeMessage: (conversationId: string, messageId: string) => void;
    markAsUnsent: (conversationId: string, messageId: string, scope?: SessionScope | null) => void;
}

const MESSAGES_LIMIT = 50;
const MAX_OBSERVATIONS = 512;
export const INITIAL_HISTORY_INDEX = 100_000;

type HistoryState = {
    nextCursor: messageService.MessageCursor | null;
    hasMore: boolean;
    loading: "initial" | "older" | null;
    olderError: string | null;
    firstItemIndex: number;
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
// After eviction, new live payloads require an authoritative read. The revision
// prevents a read crossing another eviction from repopulating the older state.
let evictionRevision = 0;
export function withdrawalEvictionRevision() { return evictionRevision; }

function wasWithdrawn(conversationId: string, id: unknown) {
    return typeof id === "string" && withdrawals.get(id) === conversationId;
}
function redactWithdrawn(row: any, conversationId: string, observed?: Map<string, Observation>) {
    const terminal = (id: string) => wasWithdrawn(conversationId, id) || observed?.get(id)?.patch?.isUnsent === true;
    const id = row._id ?? row.id;
    const target = row.replyTo?._id ?? row.replyTo?.id;
    let result = row;
    if (row.isUnsent || terminal(id)) result = { ...result, content: "", isUnsent: true };
    if (target && (row.replyTo.isUnsent || terminal(target))) {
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
    async function loadHistory(id: string, older: boolean) {
        const scope = captureSession();
        const selected = () => useConversationStore.getState().selectedConversationId === id;
        if (!scope || !isCurrentSession(scope) || !id || !selected()) return;
        const history = get().history[id] ?? initialHistory;
        if (active?.id === id && (older || history.loading === "initial")) return;
        const cursor = older ? history.nextCursor : undefined;
        if (older && (!history.hasMore || !cursor)) return;

        get().cancelHistory();
        const request: HistoryRequest = { controller: new AbortController(), observations: new Map(), overflow: false };
        active = { id, request };
        const ownsRequest = () => isCurrentSession(scope) && selected() && active?.request === request &&
            !request.controller.signal.aborted;
        set(state => ({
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
            if (request.overflow) {
                request.observations.clear();
                request.overflow = false;
                page = await read();
                if (!ownsRequest()) return;
            }
            if (request.overflow) throw new Error("Chat changed while loading history. Please retry.");
            set(state => {
                const current = state.messages[id] ?? [];
                const canonical = new Map<string, typeof current[number]>();
                for (const row of page.messages) {
                    const observation = request.observations.get(row._id);
                    if (!observation?.removed && !canonical.has(row._id)) {
                        const target = row.replyTo?._id ?? row.replyTo?.id;
                        const hiddenReply = target && request.observations.get(String(target))?.removed;
                        canonical.set(row._id, redactWithdrawn({ ...row, ...observation?.patch, ...(hiddenReply && { replyTo: null }) }, id, request.observations));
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
                            if (!observation?.removed) {
                                canonical.set(row._id, {
                                    ...(observation?.added ? row : canonical.get(row._id)),
                                    ...(row.tempId && { tempId: row.tempId }),
                                    ...observation?.patch,
                                });
                            }
                        }
                    }
                    rows = [...canonical.values()].sort((a, b) =>
                        a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 :
                            a._id < b._id ? -1 : a._id > b._id ? 1 : 0);
                    rows.push(...current.filter(row => !row._id && row.tempId));
                }
                return {
                    messages: { ...state.messages, [id]: rows },
                    history: { ...state.history, [id]: {
                        nextCursor: page.nextCursor,
                        hasMore: page.hasMore,
                        olderError: null,
                        loading: null,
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
        } finally {
            if (ownsRequest()) get().cancelHistory(id);
        }
    }

    return {
        messages: {},
        isLoading: false,
        history: {},
        error: null,
        fetchMessages: id => loadHistory(id, false),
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

        addMessage: (msg: any) =>
            set((state) => {
                const conversationId = msg.conversationId?.toString();
                if (!conversationId) return state;

                const conversationMessages = state.messages[conversationId] || [];

                msg = redactWithdrawn(msg, conversationId);

                // 1. Check if we have an optimistic message with the same tempId
                const optimisticIndex = msg.tempId
                    ? conversationMessages.findIndex((m) => m.tempId === msg.tempId)
                    : -1;

                if (optimisticIndex !== -1) {
                    if (msg._id) observe(conversationId, String(msg._id), { added: true });
                    console.log(`Store: Confirming message [${msg.tempId}] -> [${msg._id}] in ${conversationId}`);
                    // Replace optimistic message with confirmed one
                    const updatedMessages = [...conversationMessages];
                    updatedMessages[optimisticIndex] = {
                        ...updatedMessages[optimisticIndex],
                        ...msg,
                        ...conversationMessages.find((row) => row._id && String(row._id) === String(msg._id)),
                        tempId: msg.tempId,
                        status: msg.status || "sent"
                    };
                    return {
                        messages: {
                            ...state.messages,
                            [conversationId]: updatedMessages.filter((row, index) => index === optimisticIndex || !row._id || String(row._id) !== String(msg._id))
                        }
                    };
                }

                // 2. Otherwise check for duplicate by _id or id
                const newId = msg._id?.toString() || msg.id?.toString();
                const isDuplicate = newId && conversationMessages.some(
                    (m) => (m._id?.toString() || m.id?.toString()) === newId
                );

                if (isDuplicate) return state;
                if (msg._id) observe(conversationId, String(msg._id), { added: true });

                console.log(`Store: Adding new message to ${conversationId}`);
                return {
                    messages: {
                        ...state.messages,
                        [conversationId]: [...conversationMessages, msg]
                    }
                };
            }),

        updateMessage: (conversationIdInput, messageId, updates) =>
            set((state) => {
                const conversationId = conversationIdInput?.toString();
                if (!conversationId) return state;

                observe(conversationId, String(messageId), { patch: updates });
                const conversationMessages = state.messages[conversationId] || [];
                const updatedMessages = conversationMessages.map((m) => {
                    const targetId = m._id?.toString() || m.id?.toString() || m.tempId;
                    const matchId = messageId?.toString();

                    if (targetId === matchId || m.tempId === matchId) {
                        return redactWithdrawn({ ...m, ...updates, ...(m.isUnsent && { isUnsent: true }) }, conversationId);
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

        markAsUnsent: (conversationIdInput, messageId, scope = captureSession()) =>
            set((state) => {
                const conversationId = conversationIdInput?.toString();
                if (!conversationId || !isCurrentSession(scope)) return state;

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
    useMessageStore.getState().cancelHistory();
    useMessageStore.setState(useMessageStore.getInitialState(), true);
});
