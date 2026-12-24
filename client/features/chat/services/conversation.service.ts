import api from "@/api/axios";

export const fetchConversations = async (userId: string, signal?: AbortSignal) => {
    return api.get(`/conversations/`, { signal, params: { page: 1, limit: 20 } });
}

export const fetchConversationDescriptor = async (conversationId: string, signal: AbortSignal) => {
    const response = await api.get(`/conversations/${conversationId}`, { signal });
    const row = response?.data;
    if (!row || row.conversationId !== conversationId || typeof row.canSend !== "boolean" || !row.user) {
        throw new Error("Invalid selected conversation response");
    }
    return row;
};

export const createConversation = async (userId: string) => {
    return api.post(`/conversations/`, { userId });
}

export const markAsRead = async (conversationId: string) => {
    return api.patch(`/conversations/${conversationId}/read`);
}

export const deleteChatForUser = async (conversationId: string) => {
    return api.delete(`/conversations/${conversationId}`);
}
