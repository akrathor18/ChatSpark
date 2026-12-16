"use client";

import { io, type Socket } from "socket.io-client";
import { normalizeApiError } from "../api/api-error";
import { endCurrentSession, permitsSocketWork } from "./browser-session";
import { connectivityStore, probeBackend } from "./connectivity";
import { createReconnectScheduler } from "./reconnect";
import { requestSocketTicket } from "./socket-authentication";
import { captureSession, isCurrentSession, setSocketDisposer, type SessionScope } from "./session";

type EventPayloads = {
    send_message: { conversationId: string; content: string; tempId: string; replyTo?: string };
    unsend_message: { conversationId: string; messageId: string };
    mark_read: { conversationId: string };
    typing: { conversationId: string };
    stop_typing: { conversationId: string };
    join_conversation: string;
    register_user: undefined;
    get_online_users: undefined;
};

let owned: { socket: Socket; scope: SessionScope; start: () => void } | undefined;

function discardBuffers(socket: Socket) {
    socket.sendBuffer.length = 0;
    socket.receiveBuffer.length = 0;
}

export function emitSocket<Event extends keyof EventPayloads>(socket: Socket | null, scope: SessionScope | null,
    event: Event, ...args: EventPayloads[Event] extends undefined ? [] : [EventPayloads[Event]]) {
    if (!scope || !socket?.connected || owned?.socket !== socket || !permitsSocketWork(scope)) return false;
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

type RoomReply = { ok: boolean; code?: string; retryAfterMs?: number; users?: string[] };

export async function acknowledgeRoom(socket: Socket, scope: SessionScope, event: "register_user" | "get_online_users" | "set_active_conversation",
    payload?: { conversationId: string | null }): Promise<RoomReply> {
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
    return result as RoomReply;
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

// https://chatspark-p2ik.onrender.com
export function getSocket(scope = captureSession()) {
    if (!scope || !isCurrentSession(scope)) return null;
    if (owned?.scope.generation === scope.generation) return owned.socket;

    const socket = io(process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:5000/", {
        autoConnect: false, reconnection: false, forceNew: true, timeout: 8000,
    });
    let started = false;
    let rejectedTickets = 0;
    const updateSocket = (state: "connecting" | "connected" | "disconnected" | "backoff") => {
        if (isCurrentSession(scope)) connectivityStore.setState({ socket: state, socketObservedAt: Date.now() });
    };
    const eligible = () => navigator.onLine !== false && permitsSocketWork(scope);
    const scheduler = createReconnectScheduler({
        signal: scope.signal, eligible,
        waiting: () => updateSocket("backoff"),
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
            const failure = normalizeApiError(error);
            const details = error as { data?: { code?: string }; probeRetry?: number } | undefined;
            if (details?.data?.code === "TICKET_REJECTED") rejectedTickets++;
            const retry = rejectedTickets < 3 && failure.kind !== "cancelled" &&
                (!failure.status || failure.transient);
            return { retry, retryAfterMs: failure.retryAfterMs ?? details?.probeRetry };
        },
    });
    const wake = () => {
        if (!isCurrentSession(scope)) return;
        connectivityStore.setState({
            browser: navigator.onLine === false ? "offline" : "available", networkObservedAt: Date.now(),
        });
        if (navigator.onLine === false) {
            scheduler.pause();
            if (!socket.connected) updateSocket("disconnected");
        } else scheduler.wake();
    };
    socket.on("connect", () => {
        if (!permitsSocketWork(scope)) { socket.disconnect(); return; }
        rejectedTickets = 0;
        updateSocket("connected");
        connectivityStore.setState(state => ({
            connectionEpoch: state.connectionEpoch + 1, lastSocketSuccess: Date.now(), recovery: "pending",
        }));
        void acknowledgeRoom(socket, scope, "register_user").then(async registration => {
            if (!registration.ok) return;
            const snapshot = await acknowledgeRoom(socket, scope, "get_online_users");
            if (snapshot.ok && Array.isArray(snapshot.users) && snapshot.users.every(id => typeof id === "string")) {
                for (const listener of socket.listeners("online_users")) listener(snapshot.users);
            }
        }).catch(() => { /* A timed-out registration cannot establish readiness. */ });
    });
    socket.on("disconnect", () => {
        discardBuffers(socket);
        updateSocket("disconnected");
        scheduler.disconnected();
    });
    socket.on("session_expired", () => {
        if (isCurrentSession(scope)) endCurrentSession("Your session expired. Sign in again to continue.");
    });
    owned = { socket, scope, start: () => {
        if (started || !isCurrentSession(scope)) return;
        started = true;
        for (const event of ["online", "offline", "focus"]) window.addEventListener(event, wake);
        wake();
    } };
    setSocketDisposer(() => {
        owned = undefined;
        scheduler.dispose();
        for (const event of ["online", "offline", "focus"]) window.removeEventListener(event, wake);
        socket.removeAllListeners();
        socket.disconnect();
        discardBuffers(socket);
    });
    return socket;
}

export function startSocket(socket: Socket) {
    if (owned?.socket === socket) owned.start();
}
