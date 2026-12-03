import { getApiErrorMessage, isApiError } from "@/api/api-error";
import { create } from "zustand";
import * as profileService from "../services/profile.service";

interface ProfileState {
    user: any;
    isLoading: boolean;
    isCheckingUsername: boolean;
    isUploadingAvatar: boolean;
    usernameCheckValue: string;
    usernameAvailable: boolean | null;
    usernameMessage: string | null;
    error: string | null;
    getProfile: () => Promise<void>;
    checkUsername: (username: string, signal?: AbortSignal) => Promise<void>;
    updateUsername: (username: string) => Promise<boolean>;
    updateProfile: (data: { name: string, bio: string }) => Promise<boolean>;
    uploadProfilePic: (file: File) => Promise<boolean>;
    removeProfilePic: () => Promise<boolean>;
    updateNotificationSettings: (settings: any) => Promise<boolean>;
    updatePrivacySettings: (settings: any) => Promise<boolean>;
    changePassword: (data: any) => Promise<boolean>;
    deleteAccount: () => Promise<boolean>;
    setUser: (user: any) => void;
    clearUser: () => void;
}

export const useProfileStore = create<ProfileState>((set, get) => ({
    user: null,
    isLoading: false,
    isCheckingUsername: false,
    isUploadingAvatar: false,
    usernameCheckValue: "",
    usernameAvailable: null,
    usernameMessage: null,
    error: null,

    getProfile: async () => {
        try {
            set({ isLoading: true, error: null });
            const res: any = await profileService.getProfile();
            set({ user: res, isLoading: false });
        } catch (error) {
            console.error("Get Profile Error:", error);
            set({ isLoading: false, error: getApiErrorMessage(error) });
        }
    },

    setUser: (user: any) => set({ user }),

    clearUser: () => set({ user: null }),

    checkUsername: async (username, signal) => {
        if (signal?.aborted) return;
        if (!username) {
            set({ usernameCheckValue: "", usernameAvailable: null, usernameMessage: null, isCheckingUsername: false });
            return;
        }
        try {
            set({ usernameCheckValue: username, isCheckingUsername: true, error: null, usernameMessage: null, usernameAvailable: null });
            const res = await profileService.checkUsername(username, signal);
            if (signal?.aborted) return;
            set({ 
                usernameAvailable: res.available, 
                usernameMessage: res.message,
                isCheckingUsername: false 
            });
        } catch (error) {
            if (signal?.aborted) return;
            console.error("Check Username Error:", error);
            set({ 
                isCheckingUsername: false, 
                usernameAvailable: false, 
                usernameMessage: "Error checking username",
                error: getApiErrorMessage(error)
            });
        }
    },

    updateUsername: async (username: string) => {
        try {
            set({ isLoading: true, error: null });
            const res: any = await profileService.updateUsername(username);
            
            // Sync the local user state
            const currentUser = get().user;
            if (currentUser) {
                set({ user: { ...currentUser, username: username }, isLoading: false });
            } else {
                set({ user: res.user, isLoading: false });
            }
            
            return true;
        } catch (error) {
            console.error("Update Username Error:", error);
            const fallback = "Failed to update username";
            const message = isApiError(error) || !(error instanceof Error)
                ? fallback
                : getApiErrorMessage(error, fallback);
            set({ isLoading: false, error: message });
            if (isApiError(error)) throw error;
            throw new Error(message);
        }
    },

    updateProfile: async (data: { name: string, bio: string }) => {
        try {
            set({ isLoading: true, error: null });
            const res: any = await profileService.updateProfile(data);
            
            // Sync the local user state
            const currentUser = get().user;
            if (currentUser) {
                set({ user: { ...currentUser, name: data.name, bio: data.bio }, isLoading: false });
            } else {
                set({ user: res.user, isLoading: false });
            }
            
            return true;
        } catch (error) {
            console.error("Update Profile Error:", error);
            const fallback = "Failed to update profile";
            const message = isApiError(error) || !(error instanceof Error)
                ? fallback
                : getApiErrorMessage(error, fallback);
            set({ isLoading: false, error: message });
            if (isApiError(error)) throw error;
            throw new Error(message);
        }
    },

    uploadProfilePic: async (file: File) => {
        try {
            set({ isUploadingAvatar: true, error: null });
            const res: any = await profileService.uploadProfilePic(file);

            // Sync avatar into local user state
            const currentUser = get().user;
            if (currentUser && res?.data) {
                set({
                    user: { ...currentUser, avatar: res.data.avatar, avatarId: res.data.avatarId },
                    isUploadingAvatar: false,
                });
            } else {
                set({ isUploadingAvatar: false });
            }

            return true;
        } catch (error) {
            console.error("Upload Profile Pic Error:", error);
            set({ isUploadingAvatar: false, error: getApiErrorMessage(error) });
            return false;
        }
    },

    removeProfilePic: async () => {
        try {
            set({ isLoading: true, error: null });
            await profileService.removeProfilePic();

            // Sync local user state
            const currentUser = get().user;
            if (currentUser) {
                set({
                    user: { ...currentUser, avatar: undefined, avatarId: undefined },
                    isLoading: false,
                });
            } else {
                set({ isLoading: false });
            }

            return true;
        } catch (error) {
            console.error("Remove Profile Pic Error:", error);
            set({ isLoading: false, error: getApiErrorMessage(error) });
            return false;
        }
    },

    updateNotificationSettings: async (settings: any) => {
        try {
            set({ isLoading: true, error: null });
            const res: any = await profileService.updateNotificationSettings(settings);

            // Sync local user state
            const currentUser = get().user;
            if (currentUser) {
                set({
                    user: { ...currentUser, notificationSettings: res.settings },
                    isLoading: false,
                });
            } else {
                set({ isLoading: false });
            }

            return true;
        } catch (error) {
            console.error("Update Notification Settings Error:", error);
            set({ isLoading: false, error: getApiErrorMessage(error) });
            return false;
        }
    },

    updatePrivacySettings: async (settings: any) => {
        try {
            set({ isLoading: true, error: null });
            const res: any = await profileService.updatePrivacySettings(settings);

            // Sync local user state
            const currentUser = get().user;
            if (currentUser) {
                set({
                    user: { ...currentUser, privacySettings: res.settings },
                    isLoading: false,
                });
            } else {
                set({ isLoading: false });
            }

            return true;
        } catch (error) {
            console.error("Update Privacy Settings Error:", error);
            set({ isLoading: false, error: getApiErrorMessage(error) });
            return false;
        }
    },

    changePassword: async (data: any) => {
        try {
            set({ isLoading: true, error: null });
            await profileService.changePassword(data);
            set({ isLoading: false });
            return true;
        } catch (error) {
            console.error("Change Password Error:", error);
            set({ isLoading: false, error: "Password update failed" });
            return false;
        }
    },

    deleteAccount: async () => {
        try {
            set({ isLoading: true, error: null });
            await profileService.deleteAccount();
            set({ user: null, isLoading: false });
            return true;
        } catch (error) {
            console.error("Delete Account Error:", error);
            set({ isLoading: false, error: getApiErrorMessage(error) });
            return false;
        }
    },
}));

