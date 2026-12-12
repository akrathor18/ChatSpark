import { create } from "zustand";
import * as authService from "@/services/auth.service";
import { registerPrivateReset, sessionStore } from "@/lib/session";
import { credentialOperation } from "@/lib/browser-session";
import { clearProviderSession } from "@/lib/provider-session";

interface AuthState {
    isLoading: boolean;
    error: string | null;
    login: (email: string, password: string) => Promise<boolean>;
    register: (name: string, email: string, password: string) => Promise<boolean>;
    logout: () => Promise<boolean>;
}

export const useAuthStore = create<AuthState>((set) => {
    async function change(operation: () => Promise<boolean>) {
        if (sessionStore.getState().transition) return false;
        const pending = operation();
        set({ isLoading: true, error: null });
        const result = await pending;
        set({ isLoading: false, error: result ? null : sessionStore.getState().notice });
        return result;
    }
    return {
        isLoading: false, error: null,
        login: (email, password) => change(() => credentialOperation("login", id => authService.login(email, password, id))),
        register: (name, email, password) => change(() => credentialOperation("register", id => authService.register(name, email, password, id))),
        logout: () => change(() => credentialOperation("logout", async (id, scope) => {
            if (!scope) throw Error("Sign in required.");
            await authService.logout(scope.accountId, scope.issuance);
            await clearProviderSession(id);
        })),
    };
});

registerPrivateReset(() => useAuthStore.setState(useAuthStore.getInitialState(), true));
