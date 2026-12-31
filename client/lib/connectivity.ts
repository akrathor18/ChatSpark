import { createStore } from "zustand/vanilla";
import { captureSession, isCurrentSession, registerPrivateReset, type SessionScope } from "./session";
import { parseRetryAfter } from "../api/api-error";

type Reachability = "unknown" | "reachable" | "unavailable";
export type SocketState = "idle" | "connecting" | "connected" | "disconnected" | "backoff" | "failed";

export const connectivityStore = createStore(() => ({
    browser: "unknown" as "unknown" | "available" | "offline",
    gateway: "unknown" as Reachability,
    http: "unknown" as Reachability,
    socket: "idle" as SocketState,
    recovery: "idle" as "idle" | "pending" | "recovering" | "synchronized" | "incomplete",
    connectionEpoch: 0,
    networkObservedAt: 0,
    httpObservedAt: 0,
    socketObservedAt: 0,
    lastHttpSuccess: 0,
    lastSocketSuccess: 0,
    lastRecovery: 0,
    readyConversation: null as string | null,
    readyEpoch: -1,
    canSend: false,
    recoveryAttempts: 0,
    recoveryError: null as string | null,
}));
registerPrivateReset(() => connectivityStore.setState(connectivityStore.getInitialState(), true));

export function observeHttp(scope: SessionScope, started: number, gateway: Reachability, http: Reachability) {
    if (!isCurrentSession(scope) || started < connectivityStore.getState().httpObservedAt) return;
    connectivityStore.setState({
        gateway, http, httpObservedAt: started,
        ...(http === "reachable" && { lastHttpSuccess: Date.now() }),
    });
}

export function observeApiResponse(scope: SessionScope | undefined, started: number | undefined,
    status: number | undefined, upstream: boolean) {
    if (!scope || started === undefined) return;
    if (upstream && status) observeHttp(scope, started, "reachable", status >= 500 ? "unavailable" : "reachable");
    else if (!status) observeHttp(scope, started, "unknown", "unknown");
    else if (status >= 500) observeHttp(scope, started, "reachable", "unavailable");
}

export function socketDeliveryReady(scope = captureSession(), conversationId?: string | null) {
    const state = connectivityStore.getState();
    return isCurrentSession(scope) && state.socket === "connected" && state.recovery === "synchronized" &&
        state.readyEpoch === state.connectionEpoch && state.canSend && !!state.readyConversation &&
        (conversationId === undefined || state.readyConversation === conversationId);
}

export async function probeBackend(scope: SessionScope, signal: AbortSignal) {
    const started = performance.now();
    let gateway: Reachability = "unknown";
    try {
        const response = await fetch("/api/gateway/health", {
            credentials: "omit", cache: "no-store", redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        });
        gateway = "reachable";
        const body = response.ok ? await response.json() : null;
        const reachable = response.status === 200 && body?.reachable === true;
        if (!signal.aborted) observeHttp(scope, started, gateway, reachable ? "reachable" : "unavailable");
        return { reachable, retryAfterMs: parseRetryAfter(response.headers.get("retry-after")) };
    } catch {
        if (!signal.aborted) observeHttp(scope, started, gateway, gateway === "reachable" ? "unavailable" : "unknown");
        return { reachable: false };
    }
}
