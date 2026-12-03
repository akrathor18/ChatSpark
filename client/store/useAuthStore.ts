import { getApiErrorMessage } from "@/api/api-error";
import { create } from "zustand";
import * as authService from "@/services/auth.service"
import { useProfileStore } from "@/features/profile/store/useProfileStore";
import { signOut } from "next-auth/react"; // clear next-auth session on logout
interface AuthState {
    isLoading: boolean;
    error: string | null
    login: (email: string, password: string) => Promise<boolean>;
    register: (name: string, email: string, password: string) => Promise<boolean>;
    logout: () => Promise<boolean>;

}

export const useAuthStore = create<AuthState>((set) => ({
    isLoading: false,
    error: null,

    login: async (email, password) => {
        try {
            set({ isLoading: true, error: null });

            const res: any = await authService.login(email, password);
            useProfileStore.getState().setUser(res.user);
            set({ isLoading: false, error: null });
            return true;
        } catch (error) {

            set({ isLoading: false, error: getApiErrorMessage(error) });
            return false;
        }
    },
    register: async (name, email, password) => {
        try {
            set({ isLoading: true, error: null });
            const res: any = await authService.register(name, email, password);
            useProfileStore.getState().setUser(res.user);
            set({ isLoading: false, error: null });
            return true;
        } catch (error) {

            set({ isLoading: false, error: getApiErrorMessage(error) });
            return false;
        }
    },

    logout: async () => {
        try {
            set({ isLoading: true, error: null });
            await authService.logout();
            useProfileStore.getState().clearUser();
            set({ isLoading: false, error: null });
            return true;
        }
        catch (error) {
            useProfileStore.getState().clearUser();
            set({ isLoading: false, error: getApiErrorMessage(error) });
            return false;
        }
        finally {
            // The application cookie is cleared by the gateway. NextAuth has a separate session.
            await signOut({ redirect: false }).catch(() => undefined);
        }
    }


}));

