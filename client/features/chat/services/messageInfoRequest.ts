import { isCurrentSession, type SessionScope } from "@/lib/session";
import { getMessageInfo } from "./message.service";

export type MessageInfoTarget = { conversationId: string; messageId: string };
type MessageInfo = {
    _id: string;
    conversationId: string;
    content: string;
    isUnsent?: boolean;
    senderId?: { name?: string; email?: string } | string;
    status?: string;
    createdAt?: string;
    updatedAt?: string;
};
export type MessageInfoResult = { status: "loading" } | { status: "error" } | { status: "success"; info: MessageInfo };

export async function loadMessageInfo(target: MessageInfoTarget, scope: SessionScope, signal: AbortSignal,
    ownsOpening: () => boolean, publish: (result: MessageInfoResult) => void,
    read: (messageId: string, options: { signal: AbortSignal; scope: SessionScope }) => Promise<unknown> = getMessageInfo) {
    const current = () => !signal.aborted && isCurrentSession(scope) && ownsOpening();
    if (!current()) return;
    try {
        const response = await read(target.messageId, { signal, scope }) as MessageInfo | null;
        if (!current()) return;
        if (response?._id !== target.messageId || response.conversationId !== target.conversationId ||
            response.isUnsent || typeof response.content !== "string") {
            publish({ status: "error" });
            return;
        }
        publish({ status: "success", info: response });
    } catch {
        if (current()) publish({ status: "error" });
    }
}
