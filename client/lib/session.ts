import { createStore } from "zustand/vanilla";

type Status = "locked" | "verifying" | "active" | "unavailable";
export type SessionScope = { accountId: string; issuance: string; generation: number; signal: AbortSignal };
type State = {
    status: Status;
    accountId: string | null;
    generation: number;
    controller: AbortController | null;
    issuance: string | null;
    expiresAt: number | null;
    verifiedTransition: string | null;
    onboarded: boolean;
    transition: boolean;
    notice: string | null;
    ambiguous: boolean;
};

export const sessionStore = createStore<State>(() => ({
    status: "locked", issuance: null, expiresAt: null, verifiedTransition: null, onboarded: false, accountId: null, generation: 0, controller: null, transition: false, notice: null, ambiguous: false,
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
    const { status, accountId, issuance, generation, controller } = sessionStore.getState();
    return status === "active" && accountId && issuance && controller
        ? { accountId, issuance, generation, signal: controller.signal } : null;
}

export function isCurrentSession(scope: SessionScope | null): boolean {
    if (!scope || scope.signal.aborted) return false;
    const state = sessionStore.getState();
    return state.status === "active" && state.accountId === scope.accountId && state.issuance === scope.issuance &&
        state.generation === scope.generation && state.controller?.signal === scope.signal;
}

export function terminateSession(notice: string | null = null) {
    const current = sessionStore.getState();
    if (current.status !== "locked" || current.generation === 0) {
        sessionStore.setState({
            status: "locked", accountId: null, issuance: null, expiresAt: null, verifiedTransition: null, onboarded: false, controller: null,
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
