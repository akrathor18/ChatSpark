import { createStore } from "zustand/vanilla";

type Status = "locked" | "verifying" | "active" | "unavailable";
export type SessionScope = { accountId: string; generation: number; signal: AbortSignal };
type State = {
    status: Status;
    accountId: string | null;
    generation: number;
    controller: AbortController | null;
    transition: boolean;
    notice: string | null;
    ambiguous: boolean;
};

export const sessionStore = createStore<State>(() => ({
    status: "locked", accountId: null, generation: 0, controller: null, transition: false, notice: null, ambiguous: false,
}));

const resets = new Set<() => void>();
let disposeSocket: (() => void) | undefined;

export function registerPrivateReset(reset: () => void) {
    resets.add(reset);
}

export function setSocketDisposer(dispose: () => void) {
    disposeSocket = dispose;
}

export function captureSession(): SessionScope | null {
    const { status, accountId, generation, controller } = sessionStore.getState();
    return status === "active" && accountId && controller
        ? { accountId, generation, signal: controller.signal } : null;
}

export function isCurrentSession(scope: SessionScope | null): boolean {
    if (!scope || scope.signal.aborted) return false;
    const state = sessionStore.getState();
    return state.status === "active" && state.accountId === scope.accountId && state.generation === scope.generation && state.controller?.signal === scope.signal;
}

export function terminateSession(notice: string | null = null) {
    const current = sessionStore.getState();
    if (current.status !== "locked" || current.generation === 0) {
        sessionStore.setState({
            status: "locked", accountId: null, controller: null,
            generation: current.generation + 1, notice,
        });
        current.controller?.abort();
        const dispose = disposeSocket;
        disposeSocket = undefined;
        dispose?.();
        for (const reset of resets) reset();
    } else if (notice) {
        sessionStore.setState({ notice });
    }
}

export function acceptVerifiedAccount(accountId: string) {
    const state = sessionStore.getState();
    if (state.status === "active") {
        if (state.accountId !== accountId) terminateSession("The signed-in account changed. Verify your session to continue.");
        return;
    }
    // Only initial document hydration can activate from a server page prop.
    if (state.generation !== 0 || state.transition) return;
    if (typeof window !== "undefined") {
        window.addEventListener("pagehide", () => terminateSession(), { once: true });
    }
    sessionStore.setState({ status: "verifying" });
    sessionStore.setState({
        status: "active", accountId, generation: 1, controller: new AbortController(),
    });
}

export function reportVerificationUnavailable() {
    const state = sessionStore.getState();
    if (state.status === "active" || state.generation === 0) {
        terminateSession();
        sessionStore.setState({ status: "unavailable" });
    }
}

export function beginCredentialTransition() {
    if (sessionStore.getState().transition || sessionStore.getState().ambiguous) return null;
    const accountId = captureSession()?.accountId;
    sessionStore.setState({ transition: true });
    terminateSession();
    sessionStore.setState({ notice: null });
    return {
        accountId,
        finish(notice: string | null = null, ambiguous = false) {
            sessionStore.setState({ transition: false, notice, ambiguous });
        },
    };
}

export function sessionTimeout(scope: SessionScope | null, callback: () => void, milliseconds: number) {
    if (!scope || !isCurrentSession(scope)) return () => {};
    const cancel = () => {
        clearTimeout(timer);
        scope.signal.removeEventListener("abort", cancel);
    };
    const timer = setTimeout(() => {
        cancel();
        if (isCurrentSession(scope)) callback();
    }, milliseconds);
    scope.signal.addEventListener("abort", cancel, { once: true });
    return cancel;
}
