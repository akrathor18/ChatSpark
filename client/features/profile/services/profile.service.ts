import api from "@/api/axios";

export const getProfile = async (signal?: AbortSignal) => {
    return api.get("/users/profile", { signal });
}

export const updateUsername = async (username: string) => {
    return api.put("/users/username", { username });
}

export const updateProfile = async (data: { name: string, bio: string }) => {
    return api.patch("/users/profile", data);
}

export const checkUsername = async (username: string, signal?: AbortSignal) => {
    return api.get<unknown, { available: boolean; message: string }>("/users/check-username", { params: { username }, signal });
}

export const uploadProfilePic = async (file: File) => {
    const formData = new FormData();
    formData.append("profile", file);
    return api.post("/users/upload-profile", formData, {
        timeout: 45_000,
    });
}

export const removeProfilePic = async () => {
    return api.delete("/users/profile-pic");
}

export const updateNotificationSettings = async (settings: any) => {
    return api.patch("/users/notifications", settings);
}

export const updatePrivacySettings = async (settings: any) => {
    return api.patch("/users/privacy", settings);
}

export const changePassword = async (data: any) => {
    return api.post("/users/change-password", data);
}

export const deleteAccount = async (credentialAccount: string, credentialIssuance: string) => {
    return api.delete("/users/profile", { credentialAccount, credentialIssuance });
}

export const blockUser = async (targetId: string) => {
    return api.post("/users/block", { targetId });
}

export const unblockUser = async (targetId: string) => {
    return api.post("/users/unblock", { targetId });
}

export const getBlockedUsers = async (signal?: AbortSignal) => {
    return api.get("/users/blocked", { signal });
}
