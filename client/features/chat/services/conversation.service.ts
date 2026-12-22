import api from "@/api/axios";

export const fetchConversations = async (userId: string, signal?: AbortSignal) => {
    return api.get(`/conversations/`, { signal });
}

export const createConversation = async (userId: string) => {
    return api.post(`/conversations/`, { userId });
}

export const markAsRead = async (conversationId: string) => {
    return api.patch(`/conversations/${conversationId}/read`);
}

export const deleteChatForUser = async (conversationId: string) => {
    return api.delete(`/conversations/${conversationId}`);
}
