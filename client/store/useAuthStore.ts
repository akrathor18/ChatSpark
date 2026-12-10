import { getApiErrorMessage, normalizeApiError } from "@/api/api-error";
import { create } from "zustand";
import * as authService from "@/services/auth.service";
import { beginCredentialTransition, registerPrivateReset } from "@/lib/session";
import { signOut } from "next-auth/react";

interface AuthState {
    isLoading: boolean;
    error: string | null;
    login: (email: string, password: string) => Promise<boolean>;
    register: (name: string, email: string, password: string) => Promise<boolean>;
    logout: () => Promise<boolean>;
}

export const useAuthStore = create<AuthState>((set) => {
    async function changeCredentials(operation: (accountId?: string) => Promise<unknown>, signOutSession = false) {
        const transition = beginCredentialTransition();
        if (!transition) return false;
        set({ isLoading: true, error: null });
        try {
            await operation(transition.accountId);
            if (signOutSession) await signOut({ redirect: false }).catch(() => undefined);
            transition.finish();
            set({ isLoading: false, error: null });
            return true;
        } catch (error) {
            const failure = normalizeApiError(error);
            const message = getApiErrorMessage(failure);
            const ambiguous = signOutSession || !failure.status || failure.status >= 500;
            transition.finish(signOutSession ? "Sign-out could not be confirmed. Verify your session before continuing." : message, ambiguous);
            set({ isLoading: false, error: message });
            return false;
        }
    }

    return {
        isLoading: false,
        error: null,
        login: (email, password) => changeCredentials(() => authService.login(email, password)),
        register: (name, email, password) => changeCredentials(() => authService.register(name, email, password)),
        logout: () => changeCredentials(accountId => authService.logout(accountId), true),
    };
});

registerPrivateReset(() => useAuthStore.setState(useAuthStore.getInitialState(), true));
