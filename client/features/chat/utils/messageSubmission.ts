export function createMessageSubmission(conversationId: string, content: string, replyTo?: string) {
    return {
        clientMessageId: crypto.randomUUID(),
        conversationId,
        content,
        ...(replyTo !== undefined && { replyTo }),
    };
}

export type MessageSubmission = ReturnType<typeof createMessageSubmission>;

type MessageIdentity = {
    _id?: string;
    senderId?: string | { _id: string };
    clientMessageId?: string;
    tempId?: string;
};

export function matchesPendingSubmission(pending: MessageIdentity, confirmed: MessageIdentity) {
    if (pending._id || !confirmed._id) return false;
    const sender = (row: MessageIdentity) => row.senderId && typeof row.senderId === "object" ? row.senderId._id : row.senderId;
    if (confirmed.clientMessageId && pending.clientMessageId) {
        return !!sender(confirmed) && sender(pending) === sender(confirmed) &&
            confirmed.clientMessageId === pending.clientMessageId;
    }
    return !!confirmed.tempId && pending.tempId === confirmed.tempId;
}
