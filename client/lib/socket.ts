"use client";

import { io, type Socket } from "socket.io-client";
import { normalizeApiError } from "../api/api-error";
import { endCurrentSession, permitsSocketWork } from "./browser-session";
import { connectivityStore, probeBackend, socketDeliveryReady, type SocketState } from "./connectivity";
import { createReconnectScheduler } from "./reconnect";
import { requestSocketTicket } from "./socket-authentication";
import { captureSession, isCurrentSession, setSocketDisposer, type SessionScope } from "./session";
import { createChatRecovery, type RoomResult } from "../features/chat/services/chatRecovery";
import { useConversationStore } from "../features/chat/store/useConversationStore";
import type { MessageSubmission } from "../features/chat/utils/messageSubmission";

type EventPayloads = {
    send_message: MessageSubmission & { tempId: string };
    unsend_message: { conversationId: string; messageId: string };
    mark_read: { conversationId: string };
    typing: { conversationId: string };
    stop_typing: { conversationId: string };
    join_conversation: string;
    register_user: undefined;
    get_online_users: undefined;
};

let owned: { socket: Socket; scope: SessionScope; start: () => void; attach: () => () => void;
    retry: () => void; invalidate: () => void } | undefined;

function discardBuffers(socket: Socket) {
    socket.sendBuffer.length = 0;
    socket.receiveBuffer.length = 0;
}

export function emitSocket<Event extends keyof EventPayloads>(socket: Socket | null, scope: SessionScope | null,
    event: Event, ...args: EventPayloads[Event] extends undefined ? [] : [EventPayloads[Event]]) {
    if (!scope || !socket?.connected || owned?.socket !== socket || !permitsSocketWork(scope)) return false;
    if (["send_message", "unsend_message", "typing", "stop_typing"].includes(event)) {
        const id = (args[0] as { conversationId?: string } | undefined)?.conversationId;
        if (!id || !canDeliver(socket, scope, id)) return false;
    }
    const ephemeral = event === "typing" || event === "stop_typing";
    if (ephemeral) {
        socket.volatile.emit(event, ...args);
        return true;
    }
    // Socket.IO may detect an expired heartbeat despite socket.connected being true.
    // Its namespace sendBuffer is written synchronously. Never retain the rejected packet.
    const buffered = socket.sendBuffer.length;
    socket.emit(event, ...args);
    if (socket.sendBuffer.length === buffered) return true;
    socket.sendBuffer.splice(buffered);
    return false;
}

export function canDeliver(socket: Socket | null, scope: SessionScope | null, id: string) {
    return !!scope && !!socket?.connected && navigator.onLine !== false && owned?.socket === socket && permitsSocketWork(scope) &&
        useConversationStore.getState().selectedConversationId === id && socketDeliveryReady(scope, id);
}

export async function acknowledgeRoom(socket: Socket, scope: SessionScope, event: "register_user" | "get_online_users" | "set_active_conversation",
    payload?: { conversationId: string | null }): Promise<RoomResult> {
    const epoch = connectivityStore.getState().connectionEpoch;
    const current = () => owned?.socket === socket && socket.connected && permitsSocketWork(scope) &&
        connectivityStore.getState().connectionEpoch === epoch;
    if (!current()) throw new Error("Socket owner changed");
    const buffered = socket.sendBuffer.length;
    const reply = socket.timeout(3000).emitWithAck(event, ...(payload === undefined ? [] : [payload]));
    if (socket.sendBuffer.length > buffered) socket.sendBuffer.splice(buffered);
    const result: unknown = await reply;
    if (!current()) throw new Error("Socket owner changed");
    if (!result || typeof result !== "object" || !("ok" in result) || typeof result.ok !== "boolean") {
        throw new Error("Invalid room acknowledgment");
    }
    return result as RoomResult;
}

function connectWithTicket(socket: Socket, ticket: string, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return; }
        const cleanup = () => {
            clearTimeout(deadline);
            socket.off("connect", ready);
            socket.off("connect_error", failed);
            signal.removeEventListener("abort", abort);
            socket.auth = {};
        };
        const ready = () => { cleanup(); resolve(); };
        const failed = (error: Error) => {
            cleanup();
            socket.disconnect();
            discardBuffers(socket);
            reject(error);
        };
        const abort = () => failed(signal.reason);
        const deadline = setTimeout(() => failed(new Error("Socket connection timed out")), 10_000);
        socket.once("connect", ready);
        socket.once("connect_error", failed);
        signal.addEventListener("abort", abort, { once: true });
        discardBuffers(socket);
        socket.auth = { ticket };
        socket.connect();
    });
}

export function getSocket(scope = captureSession(), socketOrigin?: string) {
    if (!scope || !isCurrentSession(scope)) return null;
    if (owned?.scope.generation === scope.generation) return owned.socket;

    if (!socketOrigin) return null;
    const socket = io(socketOrigin, {
        autoConnect: false, reconnection: false, forceNew: true, timeout: 8000,
    });
    let started = false;
    let rejectedTickets = 0;
    let recovery: ReturnType<typeof createChatRecovery> | undefined;
    let attachments = 0;
    let registration: { epoch: number; promise: Promise<void> } | undefined;
    function register() {
        const epoch = connectivityStore.getState().connectionEpoch;
        if (registration?.epoch === epoch) return registration.promise;
        const promise = (async () => {
            const reply = await acknowledgeRoom(socket, scope!, "register_user");
            if (!reply.ok) throw Object.assign(Error("Personal registration unavailable"), { retryAfterMs: reply.retryAfterMs });
            void acknowledgeRoom(socket, scope!, "get_online_users").then(snapshot => {
                if (snapshot.ok && Array.isArray(snapshot.users) && snapshot.users.every(id => typeof id === "string")) {
                    for (const listener of socket.listeners("online_users")) listener(snapshot.users);
                }
            }).catch(() => {});
        })();
        registration = { epoch, promise };
        void promise.catch(() => { if (registration?.promise === promise) registration = undefined; });
        return promise;
    }
    const updateSocket = (state: SocketState) => {
        if (isCurrentSession(scope)) connectivityStore.setState({ socket: state, socketObservedAt: Date.now() });
    };
    const eligible = () => navigator.onLine !== false && permitsSocketWork(scope);
    const scheduler = createReconnectScheduler({
        signal: scope.signal, eligible,
        waiting: () => updateSocket("backoff"),
        exhausted: () => updateSocket("failed"),
        async attempt(signal, failures) {
            updateSocket("connecting");
            const evidence = connectivityStore.getState();
            if (failures && (evidence.http !== "reachable" || Date.now() - evidence.lastHttpSuccess > 30_000)) {
                const probe = await probeBackend(scope, signal);
                if (!probe.reachable) throw Object.assign(new Error("Backend probe failed"), { probeRetry: probe.retryAfterMs });
            }
            if (signal.aborted || !eligible()) throw new Error("Socket attempt cancelled");
            const ticket = await requestSocketTicket(scope, signal);
            if (signal.aborted || !eligible()) throw new Error("Socket attempt cancelled");
            await connectWithTicket(socket, ticket, signal);
            if (!socket.connected) throw new Error("Socket disconnected during connection");
        },
        failed(error) {
            updateSocket("disconnected");
            recovery?.transportChanged();
            const failure = normalizeApiError(error);
            const details = error as { data?: { code?: string }; probeRetry?: number } | undefined;
            if (details?.data?.code === "TICKET_REJECTED") rejectedTickets++;
            const retry = rejectedTickets < 3 && failure.kind !== "cancelled" &&
                (!failure.status || failure.transient);
            return { retry, retryAfterMs: failure.retryAfterMs ?? details?.probeRetry };
        },
    });
    const wake = () => {
        if (!isCurrentSession(scope) || document.hidden) return;
        const returningOnline = connectivityStore.getState().browser === "offline" && navigator.onLine !== false;
        connectivityStore.setState({
            browser: navigator.onLine === false ? "offline" : "available", networkObservedAt: Date.now(),
            ...(returningOnline && { recovery: "pending", readyEpoch: -1, readyConversation: null, canSend: false }),
        });
        if (navigator.onLine === false) {
            scheduler.pause();
            if (!socket.connected && connectivityStore.getState().socket !== "failed") updateSocket("disconnected");
            if (!socket.connected) recovery?.transportChanged();
        } else {
            scheduler.wake();
            if (returningOnline && socket.connected) recovery?.retry();
            else recovery?.wake();
        }
    };
    socket.on("connect", () => {
        if (!permitsSocketWork(scope)) { socket.disconnect(); return; }
        if (connectivityStore.getState().socket === "connected") return;
        rejectedTickets = 0;
        updateSocket("connected");
        connectivityStore.setState(state => ({
            connectionEpoch: state.connectionEpoch + 1, lastSocketSuccess: Date.now(), recovery: "pending",
            readyEpoch: -1, readyConversation: null, canSend: false,
        }));
        void register().catch(() => {});
        recovery?.transportChanged();
    });
    socket.on("disconnect", () => {
        discardBuffers(socket);
        updateSocket("disconnected");
        registration = undefined;
        connectivityStore.setState({ recovery: "pending", readyEpoch: -1, readyConversation: null, canSend: false });
        recovery?.transportChanged();
        scheduler.disconnected();
    });
    socket.on("session_expired", () => {
        if (isCurrentSession(scope)) endCurrentSession("Your session expired. Sign in again to continue.");
    });
    owned = { socket, scope, retry: () => { rejectedTickets = 0; scheduler.retry(); recovery?.retry(); }, invalidate: () => recovery?.invalidate(), attach: () => {
        attachments++;
        if (!recovery) {
            recovery = createChatRecovery({ scope, connected: () => socket.connected,
                eligible: () => owned?.socket === socket && permitsSocketWork(scope), register,
                select: id => acknowledgeRoom(socket, scope, "set_active_conversation", { conversationId: id }) });
            if (socket.connected || ["disconnected", "backoff", "failed"].includes(connectivityStore.getState().socket) || navigator.onLine === false) recovery.transportChanged();
        }
        return () => {
            attachments--;
            queueMicrotask(() => {
                if (attachments || owned?.socket !== socket) return;
                recovery?.dispose(); recovery = undefined;
                connectivityStore.setState({ recovery: "idle", readyEpoch: -1, readyConversation: null, canSend: false });
                if (socket.connected && permitsSocketWork(scope)) void acknowledgeRoom(socket, scope, "set_active_conversation", { conversationId: null }).catch(() => {});
            });
        };
    }, start: () => {
        if (started || !isCurrentSession(scope)) return;
        started = true;
        for (const event of ["online", "offline", "focus"]) window.addEventListener(event, wake);
        document.addEventListener("visibilitychange", wake);
        wake();
    } };
    setSocketDisposer(() => {
        recovery?.dispose(); recovery = undefined;
        owned = undefined;
        scheduler.dispose();
        for (const event of ["online", "offline", "focus"]) window.removeEventListener(event, wake);
        document.removeEventListener("visibilitychange", wake);
        socket.removeAllListeners();
        socket.disconnect();
        discardBuffers(socket);
    });
    return socket;
}

export function startSocket(socket: Socket) {
    if (owned?.socket === socket) owned.start();
}

export function attachChatRecovery(socket: Socket) { return owned?.socket === socket ? owned.attach() : () => {}; }
export function retryChatRecovery() { owned?.retry(); }
export function invalidateChatRecovery() { owned?.invalidate(); }
