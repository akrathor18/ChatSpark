import api from "@/api/axios";
import { ApiError } from "@/api/api-error";
import type { SessionScope } from "@/lib/session";
import { createMessageSubmission, type MessageSubmission } from "../utils/messageSubmission";

export type MessageCursor = { createdAt: string; id: string };
type HistoryRow = { replyTo?: { _id?: string; id?: string } | null; _id: string; createdAt: string; conversationId: string;
    content?: unknown; isUnsent?: unknown;
    senderId?: string | { _id: string }; clientMessageId?: string };
type HistoryPage = { messages: HistoryRow[]; nextCursor: MessageCursor | null; hasMore: boolean };

const isId = (value: unknown) => typeof value === "string" && value.length === 24 && /^[a-f0-9]{24}$/.test(value);
const isTimestamp = (value: unknown) => typeof value === "string" && value.length === 24 &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isRow = (value: unknown): value is HistoryRow =>
    isRecord(value) && isId(value._id) && isTimestamp(value.createdAt) && typeof value.conversationId === "string";
const isCursor = (value: unknown): value is MessageCursor =>
    isRecord(value) && isId(value.id) && isTimestamp(value.createdAt);

export function invalidHistoryResponse() {
    return new ApiError({ kind: "unknown", message: "The server returned an invalid message history page.", transient: false });
}

export const fetchMessages = async (conversationId: string, options: {
    limit: number; cursor?: MessageCursor; signal: AbortSignal; scope: SessionScope;
}): Promise<HistoryPage> => {
    const { limit, cursor, signal, scope } = options;
    const page = await api.get<unknown, unknown>(`/messages/${conversationId}`, {
        params: { pagination: "cursor", limit, beforeCreatedAt: cursor?.createdAt, beforeId: cursor?.id },
        signal, sessionScope: scope,
    });
    if (!isRecord(page) || !Array.isArray(page.messages) || page.messages.length > limit ||
        !page.messages.every(isRow) || typeof page.hasMore !== "boolean") throw invalidHistoryResponse();
    const { messages, hasMore, nextCursor } = page;
    if (messages.some(row => row.conversationId !== conversationId)) throw invalidHistoryResponse();
    const oldest = messages[0];
    if (hasMore ? (!isCursor(nextCursor) || messages.length !== limit ||
        nextCursor.id !== oldest._id || nextCursor.createdAt !== oldest.createdAt) : nextCursor !== null) {
        throw invalidHistoryResponse();
    }
    if (cursor && messages.some(row => row.createdAt > cursor.createdAt ||
        (row.createdAt === cursor.createdAt && row._id >= cursor.id))) throw invalidHistoryResponse();
    return { messages, hasMore, nextCursor: nextCursor as MessageCursor | null };
}

export const sendMessage = async (conversationId: string, content: string,
    options?: Pick<MessageSubmission, "clientMessageId" | "replyTo">) => {
    const submission = options
        ? { conversationId, content, replyTo: options.replyTo, clientMessageId: options.clientMessageId }
        : createMessageSubmission(conversationId, content);
    return api.post("/messages", submission);
}

export const unsendMessage = async (messageId: string) => {
    return api.patch(`/messages/${messageId}/unsend`);
}

export const deleteMessageForMe = async (messageId: string) => {
    return api.patch(`/messages/${messageId}/delete-for-me`);
}

export const getMessageInfo = async (messageId: string, options?: { signal: AbortSignal; scope: SessionScope }) => {
    return api.get<unknown, HistoryRow>(`/messages/${messageId}/info`, options && { signal: options.signal, sessionScope: options.scope });
}

export const editMessage = async (messageId: string, content: string) => {
    return api.patch(`/messages/${messageId}/edit`, { content });
}
