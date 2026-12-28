import { createStore } from "zustand/vanilla";
import { endCurrentSession, permitsSocketWork } from "@/lib/browser-session";
import { connectivityStore } from "@/lib/connectivity";
import { deleteEncryptedSnapshot, readEncryptedSnapshot, writeEncryptedSnapshot, type OfflinePartition } from "@/lib/offline-storage";
import { captureSession, isCurrentSession, sessionStore, type SessionScope } from "@/lib/session";
import { eligible } from "@/lib/transition-record";
import { fetchConversations } from "./conversation.service";
import { fetchMessages } from "./message.service";

const revisionKey = "chatspark.offline.snapshot-revision";
const lifetime = 24 * 60 * 60 * 1000;
const maxMessages = 50;
const maxBytes = 1024 * 1024;
type SnapshotMessage = { id: string; text: string; own: boolean };
export const offlineSnapshotStore = createStore(() => ({
    status: "empty" as "empty" | "saving" | "saved" | "failed",
    messages: null as SnapshotMessage[] | null,
    awaitingRecovery: false,
}));

type Snapshot = {
    scope: SessionScope; owner: OfflinePartition; id: string; revision: string | null;
    expiresAt: number; deadline: number; controller: AbortController;
    key?: CryptoKey; dispose?: () => void;
};
let current: Snapshot | undefined;

export function snapshotOffline() {
    const { browser, http, socket } = connectivityStore.getState();
    return browser === "offline" || (http === "unavailable" && socket !== "connected");
}

function owns(snapshot: Snapshot) {
    if (snapshot !== current || !isCurrentSession(snapshot.scope) || document.hidden ||
        Date.now() >= snapshot.expiresAt || performance.now() >= snapshot.deadline) return false;
    try { return localStorage.getItem(revisionKey) === snapshot.revision &&
        eligible()?.id === snapshot.owner.transitionId; }
    catch { return false; }
}

export function canDisplaySnapshot() {
    return !!current && owns(current) && snapshotOffline();
}

export function discardOfflineSnapshot() {
    const snapshot = current;
    current = undefined;
    offlineSnapshotStore.setState({ status: "empty", messages: null });
    if (!snapshot) return;
    snapshot.key = undefined;
    snapshot.controller.abort();
    snapshot.dispose?.();
    void deleteEncryptedSnapshot(snapshot.owner, snapshot.id);
}

// Per-user deletes are not broadcast by the server. Fence other tabs before
// submitting them, and on observations that supersede an authorized page.
export function invalidateOfflineSnapshot() {
    const scope = captureSession();
    if (!scope) return;
    discardOfflineSnapshot();
    try { localStorage.setItem(revisionKey, crypto.randomUUID()); }
    catch {
        queueMicrotask(() => {
            if (isCurrentSession(scope)) endCurrentSession("Chat access is locked because browser storage could not be verified.");
        });
    }
}

export async function saveOfflineSnapshot(conversationId: string, stillSelected: () => boolean, hidden: (id: string) => boolean) {
    const scope = captureSession();
    const transitionId = sessionStore.getState().verifiedTransition;
    const started = Date.now();
    const expiresAt = Math.min(started + lifetime, sessionStore.getState().expiresAt ?? 0);
    if (!scope || !transitionId || !permitsSocketWork(scope) || snapshotOffline()) return;
    if (expiresAt <= started) {
        discardOfflineSnapshot();
        offlineSnapshotStore.setState({ status: "failed" });
        return;
    }
    discardOfflineSnapshot();
    let snapshot: Snapshot | undefined;
    try {
        snapshot = {
            scope, owner: { accountId: scope.accountId, transitionId },
            id: crypto.randomUUID(), revision: localStorage.getItem(revisionKey), expiresAt,
            deadline: performance.now() + (expiresAt - started), controller: new AbortController(),
        };
        const candidate = snapshot;
        current = candidate;
        const verify = () => { if (current === candidate && !owns(candidate)) discardOfflineSnapshot(); };
        const storage = (event: StorageEvent) => { if (event.key === revisionKey || event.key === null) verify(); };
        scope.signal.addEventListener("abort", discardOfflineSnapshot, { once: true });
        window.addEventListener("storage", storage);
        window.addEventListener("focus", verify);
        document.addEventListener("visibilitychange", verify);
        const timeout = setTimeout(() => { if (current === candidate) discardOfflineSnapshot(); }, expiresAt - started);
        candidate.dispose = () => {
            clearTimeout(timeout);
            scope.signal.removeEventListener("abort", discardOfflineSnapshot);
            window.removeEventListener("storage", storage);
            window.removeEventListener("focus", verify);
            document.removeEventListener("visibilitychange", verify);
        };
        offlineSnapshotStore.setState({ status: "saving" });
        const signal = AbortSignal.any([scope.signal, candidate.controller.signal]);
        const { messages } = await fetchMessages(conversationId, { limit: maxMessages, signal, scope });
        if (!owns(candidate) || !stillSelected() || snapshotOffline()) throw new Error("Snapshot authorization changed");
        const response = await fetchConversations(scope.accountId, signal, scope);
        const list: unknown = Array.isArray(response) ? response : response?.data;
        if (!owns(candidate) || !stillSelected() || snapshotOffline() ||
            !Array.isArray(list) || !list.some(row => row?.conversationId === conversationId)) {
            throw new Error("Conversation is not available for offline viewing");
        }
        const rows: SnapshotMessage[] = [];
        for (const row of messages) {
            if (row.isUnsent === true || hidden(row._id) || typeof row.content !== "string" || !row.content) continue;
            const sender = typeof row.senderId === "string" ? row.senderId : row.senderId?._id;
            rows.push({ id: row._id, text: row.content, own: sender === scope.accountId });
        }
        const plaintext = new TextEncoder().encode(JSON.stringify(rows));
        if (plaintext.byteLength > maxBytes) throw new Error("Snapshot is too large");
        const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
        const mayWrite = () => owns(candidate) && stillSelected() && !snapshotOffline();
        if (!mayWrite()) throw new Error("Snapshot authorization changed");
        const result = await writeEncryptedSnapshot(scope, { iv, ciphertext, snapshotId: candidate.id }, mayWrite);
        if (!result.ok || !mayWrite()) {
            void deleteEncryptedSnapshot(candidate.owner, candidate.id);
            throw new Error("Snapshot was not saved");
        }
        candidate.key = key;
        offlineSnapshotStore.setState({ status: "saved" });
    } catch {
        if (current === snapshot) {
            discardOfflineSnapshot();
            offlineSnapshotStore.setState({ status: "failed" });
        }
    }
}

export async function openOfflineSnapshot() {
    const snapshot = current;
    if (!snapshot?.key || !canDisplaySnapshot()) return;
    try {
        const { key } = snapshot;
        const result = await readEncryptedSnapshot(snapshot.scope);
        if (!owns(snapshot) || !snapshotOffline()) return;
        if (!result.ok || result.value?.snapshotId !== snapshot.id) throw new Error("Snapshot is unavailable");
        const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: result.value.iv }, key, result.value.ciphertext);
        if (owns(snapshot) && snapshotOffline()) {
            offlineSnapshotStore.setState({ messages: JSON.parse(new TextDecoder().decode(clear)) });
        }
    } catch {
        if (current === snapshot) discardOfflineSnapshot();
    }
}

sessionStore.subscribe((_, previous) => {
    if (sessionStore.getState().generation !== previous.generation) {
        discardOfflineSnapshot();
        offlineSnapshotStore.setState({ awaitingRecovery: false });
    }
});

connectivityStore.subscribe((state, previous) => {
    const offline = snapshotOffline();
    if (offline && current && !offlineSnapshotStore.getState().awaitingRecovery) {
        offlineSnapshotStore.setState({ awaitingRecovery: true });
    }
    if (current && (state.connectionEpoch !== previous.connectionEpoch ||
        (!offline && offlineSnapshotStore.getState().awaitingRecovery))) discardOfflineSnapshot();
    if (!offline && (state.lastRecovery !== previous.lastRecovery || previous.recovery !== "synchronized") && state.recovery === "synchronized" &&
        offlineSnapshotStore.getState().awaitingRecovery) offlineSnapshotStore.setState({ awaitingRecovery: false });
});
