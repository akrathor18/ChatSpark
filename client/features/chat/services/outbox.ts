import { createStore } from "zustand/vanilla";
import api from "@/api/axios";
import { normalizeApiError } from "@/api/api-error";
import { permitsSocketWork } from "@/lib/browser-session";
import { connectivityStore } from "@/lib/connectivity";
import { readOutbox, removeOutboxEntry, writeOutboxEntry, type OutboxEntry } from "@/lib/offline-storage";
import { retryDelay } from "@/lib/reconnect";
import { sessionStore, type SessionScope } from "@/lib/session";
import type { MessageSubmission } from "../utils/messageSubmission";

const wakeKey = "chatspark.offline.outbox-wake";
const maxMessageLength = 10_000;
const mongoId = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
export const outboxStore = createStore(() => ({ entries: [] as OutboxEntry[], ready: false, notice: "", keyNotice: "" }));

type ActiveOutbox = {
    enqueue: (submission: MessageSubmission, stillSelected: () => boolean) => Promise<boolean>;
    remove: (id: string) => void;
};
let active: ActiveOutbox | undefined;

export function enqueueOutboxMessage(submission: MessageSubmission, stillSelected: () => boolean) {
    return active?.enqueue(submission, stillSelected) ?? Promise.resolve(false);
}

export function dismissOutboxEntry(id: string) {
    active?.remove(id);
}

export function startOutbox(scope: SessionScope) {
    const transition = sessionStore.getState().verifiedTransition;
    if (!transition || !navigator.locks || !crypto.subtle || !permitsSocketWork(scope)) return () => {};
    const controller = new AbortController();
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    const request = { sessionScope: scope, signal, headers: { "X-ChatSpark-Expected-Transition": transition } };
    const lock = `chatspark.outbox.${transition}`;
    const owns = () => active === owner && !signal.aborted && permitsSocketWork(scope);
    const online = () => navigator.onLine !== false;
    const canReplay = () => {
        const state = connectivityStore.getState();
        return online() && state.browser === "available" && state.socket === "connected" &&
            state.recovery === "synchronized" && state.readyEpoch === state.connectionEpoch;
    };
    let key: CryptoKey | undefined;
    let deadline = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let needsWake = false;
    let keyDenied = false;
    let keyRetryAt = 0;

    function notify() {
        try { localStorage.setItem(wakeKey, crypto.randomUUID()); } catch { /* Delivery still has the Web Lock. */ }
    }

    async function refresh() {
        const result = await readOutbox(scope);
        if (!owns()) return;
        if (result.ok) outboxStore.setState({ entries: result.value });
        else outboxStore.setState({ notice: "The message outbox could not be read." });
    }

    const associatedData = (entry: Pick<OutboxEntry, "id" | "conversationId" | "expiresAt">) =>
        new TextEncoder().encode(JSON.stringify([
            scope.accountId, transition, scope.issuance, entry.id, entry.conversationId, entry.expiresAt,
        ]));

    async function provision() {
        if (key && Date.now() < deadline) return true;
        if (keyDenied || Date.now() < keyRetryAt || !online() || !owns()) return false;
        try {
            const result = await api.post<unknown, { key?: string; expiresAt?: number }>("/auth/outbox-key", {}, request);
            const ceiling = sessionStore.getState().expiresAt;
            if (!owns()) return false;
            if (!result?.key || typeof result.expiresAt !== "number" || !Number.isSafeInteger(result.expiresAt) ||
                !ceiling || result.expiresAt > ceiling || result.expiresAt <= Date.now()) throw new Error("Invalid outbox key");
            const raw = Uint8Array.from(atob(result.key), character => character.charCodeAt(0));
            try {
                if (raw.byteLength !== 32) throw new Error("Invalid outbox key");
                const recovered = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
                if (!owns() || result.expiresAt <= Date.now()) return false;
                key = recovered;
                deadline = result.expiresAt;
            } finally { raw.fill(0); }
            expiryTimer = setTimeout(() => {
                if (!owns()) return;
                key = undefined;
                keyDenied = true;
                outboxStore.setState({ ready: false, keyNotice: "Sign in again online to set up offline sending." });
                wake();
            }, deadline - Date.now());
            outboxStore.setState({ ready: true, keyNotice: "" });
            return true;
        } catch (error) {
            if (owns()) {
                const failure = normalizeApiError(error);
                keyDenied = failure.backendCode === "OUTBOX_SESSION_UNAVAILABLE";
                keyRetryAt = Date.now() + Math.max(5000, failure.retryAfterMs ?? 0);
                const keyNotice = failure.backendCode === "OUTBOX_UNCONFIGURED"
                    ? "Offline sending is not configured on this server. Send when you’re back online."
                    : keyDenied ? "Sign in again online to set up offline sending."
                    : "Offline sending couldn’t be set up. Reconnect and try again.";
                outboxStore.setState({ ready: false, keyNotice });
            }
            return false;
        }
    }

    async function deliver(entry: OutboxEntry) {
        if (!owns()) return;
        if (entry.expiresAt <= Date.now()) {
            await writeOutboxEntry(scope, { ...entry, state: "failed", failure: "expired", sealed: undefined });
            return;
        }
        if (!key || !canReplay()) return;
        let submission: MessageSubmission;
        try {
            if (!entry.sealed || entry.expiresAt !== deadline) throw new Error("Outbox key mismatch");
            const decrypted = await crypto.subtle.decrypt({
                name: "AES-GCM", iv: entry.sealed.iv, additionalData: associatedData(entry),
            }, key, entry.sealed.ciphertext);
            const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(decrypted));
            if (typeof data?.content !== "string" || !data.content.trim() || data.content.length > maxMessageLength ||
                (data.replyTo !== undefined && !mongoId(data.replyTo))) throw new Error("Invalid outbox message");
            submission = { clientMessageId: entry.id, conversationId: entry.conversationId, content: data.content, replyTo: data.replyTo };
        } catch {
            if (owns()) await writeOutboxEntry(scope, { ...entry, state: "failed", failure: "unrecoverable" });
            return;
        }
        if (!owns() || !canReplay() || Date.now() >= deadline) return;
        const sending: OutboxEntry = { ...entry, state: "sending", attempts: entry.attempts + 1 };
        if (!(await writeOutboxEntry(scope, sending)).ok || !owns() || !canReplay() || Date.now() >= deadline) return;
        outboxStore.setState(state => ({ entries: state.entries.map(row => row.id === entry.id ? sending : row) }));
        try {
            const response = await api.post<unknown, { message?: { _id?: string; clientMessageId?: string; conversationId?: string; senderId?: string } }>(
                "/messages/outbox", submission, request,
            );
            if (!owns()) return;
            const message = response?.message;
            if (!mongoId(message?._id) || message?.clientMessageId !== entry.id ||
                message.conversationId !== entry.conversationId || message.senderId !== scope.accountId) {
                throw new Error("Canonical outbox confirmation unavailable");
            }
            await writeOutboxEntry(scope, { ...sending, state: "sent", sealed: undefined });
        } catch (error) {
            if (!owns()) return;
            const failure = normalizeApiError(error);
            if (failure.backendCode === "OUTBOX_SESSION_UNAVAILABLE" || failure.backendCode === "OUTBOX_TRANSITION_MISMATCH") {
                key = undefined;
                keyDenied = true;
                await writeOutboxEntry(scope, { ...sending, state: "failed", failure: "unrecoverable", sealed: undefined });
                return;
            }
            // An absent confirmation can follow a committed send.
            const retryable = failure.transient || failure.kind === "cancelled" || failure.status === undefined;
            if (retryable && sending.attempts < 8) {
                const retryAt = Math.min(deadline, Date.now() + Math.max(retryDelay(sending.attempts), failure.retryAfterMs ?? 0));
                await writeOutboxEntry(scope, { ...sending, state: "queued", retryAt });
            } else {
                await writeOutboxEntry(scope, { ...sending, state: "failed", failure: retryable ? undefined : "denied",
                    ...(!retryable && { sealed: undefined }) });
            }
        }
    }

    async function run() {
        if (!owns()) return;
        if (busy) { needsWake = true; return; }
        busy = true;
        clearTimeout(timer);
        let next = 0;
        try {
            await refresh();
            if (!owns()) return;
            const ready = await provision();
            const pending = outboxStore.getState().entries.filter(row => row.state === "queued" || row.state === "sending");
            if (!pending.length) return;
            if (!canReplay()) return;
            if (!ready && !keyDenied && !pending.some(row => row.expiresAt <= Date.now())) {
                if (online()) next = 5000;
                return;
            }
            await navigator.locks.request(lock, { ifAvailable: true }, async held => {
                if (!held || !owns()) { next = 1500; return; }
                const result = await readOutbox(scope);
                if (!result.ok || !owns()) return;
                const entry = result.value.find(row => (row.state === "queued" || row.state === "sending") &&
                    (ready || keyDenied || row.expiresAt <= Date.now()));
                if (!entry) return;
                if (keyDenied || entry.expiresAt <= Date.now()) {
                    await writeOutboxEntry(scope, { ...entry, state: "failed",
                        failure: entry.expiresAt <= Date.now() ? "expired" : "unrecoverable", sealed: undefined });
                } else {
                    const due = entry.retryAt - Date.now();
                    if (due > 0) { next = due; return; }
                    if (!canReplay()) return;
                    await deliver(entry);
                }
                notify();
                next = 500;
            });
            await refresh();
        } catch {
            if (owns()) outboxStore.setState({ notice: "The outbox could not be processed. Messages remain queued." });
        } finally {
            busy = false;
            if (owns() && (needsWake || next)) timer = setTimeout(() => void run(), needsWake ? 0 : next);
            needsWake = false;
        }
    }

    const owner: ActiveOutbox = {
        async enqueue(submission, stillSelected) {
            if (!owns() || !key || Date.now() >= deadline || !mongoId(submission.conversationId) ||
                !submission.content.trim() || submission.content.length > maxMessageLength ||
                (submission.replyTo !== undefined && !mongoId(submission.replyTo))) return false;
            try {
                const entry = {
                    id: submission.clientMessageId, conversationId: submission.conversationId, expiresAt: deadline,
                    queuedAt: Date.now(), retryAt: 0, attempts: 0, kind: "send-message" as const,
                    issuance: scope.issuance, state: "queued" as const,
                };
                const iv = crypto.getRandomValues(new Uint8Array(12));
                const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: associatedData(entry) },
                    key, new TextEncoder().encode(JSON.stringify({ content: submission.content, replyTo: submission.replyTo })));
                const accepted = await navigator.locks.request(`${lock}.enqueue`, { signal }, async () => {
                    const rows = await readOutbox(scope);
                    if (!owns() || !stillSelected() || !rows.ok || rows.value.length >= 50 || Date.now() >= deadline) return false;
                    return (await writeOutboxEntry(scope, { ...entry, sealed: { ciphertext, iv } }, true)).ok;
                });
                if (accepted && owns()) {
                    notify();
                    void run();
                    return true;
                }
            } catch { /* The composer keeps the draft. */ }
            if (owns()) outboxStore.setState({ notice: "Message not queued. The outbox is full or unavailable." });
            return false;
        },
        remove(id) {
            if (!owns()) return;
            void navigator.locks.request(lock, { signal }, async () => {
                const rows = await readOutbox(scope);
                const entry = rows.ok && rows.value.find(item => item.id === id);
                if (!entry || !owns() || (entry.state !== "failed" && entry.state !== "sent")) return;
                await removeOutboxEntry(scope, id);
                notify();
                await refresh();
            }).catch(() => {});
        },
    };
    active = owner;
    outboxStore.setState(outboxStore.getInitialState(), true);
    const wake = () => void run();
    const storage = (event: StorageEvent) => { if (event.key === wakeKey) wake(); };
    const stopWatching = connectivityStore.subscribe((state, previous) => {
        if (state.socket !== previous.socket || state.http !== previous.http || state.browser !== previous.browser ||
            state.recovery !== previous.recovery) wake();
    });
    const stop = () => {
        controller.abort();
        clearTimeout(timer);
        clearTimeout(expiryTimer);
        key = undefined;
        stopWatching();
        window.removeEventListener("online", wake);
        window.removeEventListener("focus", wake);
        window.removeEventListener("storage", storage);
        scope.signal.removeEventListener("abort", stop);
        if (active === owner) {
            active = undefined;
            outboxStore.setState(outboxStore.getInitialState(), true);
        }
    };
    scope.signal.addEventListener("abort", stop, { once: true });
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("storage", storage);
    wake();
    return stop;
}
