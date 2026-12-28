import { uuid } from "./transition-id";
import { captureSession, isCurrentSession, sessionStore, terminateSession, type SessionScope } from "./session";
import { clearOfflinePartition, clearRetiredOfflineTransition, type OfflinePartition } from "./offline-storage";
import { commitEligible, denials, eligible, invalidateHead, namespace, ownsPending, positive,
    publishDenial, readHead, retire, writeRecord, type Operation, type RecordState } from "./transition-record";

const signInNotice = "Your session ended. Sign in again to continue.";
const storageNotice = "This tab is locked. The browser could not save session state for future visits.";
const busyNotice = "Another sign-in operation is pending. Sign in again to start a new attempt.";
const lockName = namespace + "credentials";
const oauthKey = namespace + "oauth-return";
const offlinePurgePrefix = namespace + "offline-purge.";
const activeOfflinePurges = new Set<string>();
let channel: BroadcastChannel | undefined;
let verification: AbortController | undefined;
let verifyingId: string | undefined;
let blockedId: string | undefined;
let lastVerified = 0;
let attached = false;
let documentEpoch = 0;
let offlineOwner: OfflinePartition | undefined;

function rememberOfflinePurge(transitionId: string | undefined) {
    if (!uuid(transitionId)) return;
    try { localStorage.setItem(offlinePurgePrefix + transitionId, "1"); }
    catch { /* Storage failure never prevents the durable logout attempt. */ }
}

function resumeOfflinePurges() {
    try {
        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);
            if (!key?.startsWith(offlinePurgePrefix)) continue;
            const transitionId = key.slice(offlinePurgePrefix.length);
            if (!uuid(transitionId) || localStorage.getItem(key) !== "1" || activeOfflinePurges.has(key)) continue;
            // A marker can outlive a crash before denial. A pending global
            // denial alone leaves the current transition protected from purge.
            const canPurge = () => {
                try {
                    return readHead()?.id !== transitionId ||
                        denials(transitionId).some(denyKey => localStorage.getItem(denyKey) === transitionId);
                } catch { return false; }
            };
            if (!canPurge()) continue;
            activeOfflinePurges.add(key);
            void clearRetiredOfflineTransition(transitionId, canPurge).then(result => {
                try {
                    if (result.ok && localStorage.getItem(key) === "1") localStorage.removeItem(key);
                } catch { /* A committed purge can be retried idempotently. */ }
                finally { activeOfflinePurges.delete(key); }
            });
        }
    } catch { /* Session coordination handles durable storage errors independently. */ }
}

function retireOfflineStorage(next?: OfflinePartition) {
    const previous = offlineOwner;
    if (!previous || (previous.transitionId === next?.transitionId && previous.accountId === next.accountId)) return;
    offlineOwner = undefined;
    if (previous.transitionId !== next?.transitionId) rememberOfflinePurge(previous.transitionId);
    void clearOfflinePartition(previous);
}

function lock(notice?: string) {
    verification?.abort();
    verification = undefined;
    verifyingId = undefined;
    document.documentElement.removeAttribute("data-private-visible");
    terminateSession(notice);
}

function notify(id: string, kind = "changed") {
    try { channel?.postMessage(JSON.stringify({ v: 1, kind, transitionId: id })); } catch { /* The durable write still wakes storage listeners. */ }
}

function storageFailure(id: string) {
    blockedId = id;
    let signalId = id;
    try {
        if (!uuid(signalId)) signalId = crypto.randomUUID();
        rememberOfflinePurge(offlineOwner?.transitionId);
        publishDenial(crypto.randomUUID(), uuid(id) ? id : "1");
        retireOfflineStorage();
        resumeOfflinePurges();
        lock("This browser is locked. Session storage could not be verified. Sign in explicitly to continue.");
    } catch {
        lock(storageNotice);
        try { if (readHead()?.id === id) invalidateHead(); } catch { /* Persistence could not be guaranteed. */ }
    }
    notify(uuid(signalId) ? signalId : crypto.randomUUID(), "storage-failed");
}

async function identity(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(10000);
    const response = await fetch("/api/auth/identity", { headers: { "X-ChatSpark-Request": "1" }, cache: "no-store", redirect: "error",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
    if (response.status === 401) return null;
    if (!response.ok) throw Error("Authentication is temporarily unavailable.");
    const value = await response.json();
    if (!uuid(value.issuance) || !uuid(value.transitionId) || typeof value.accountId !== "string" ||
        !/^[a-f0-9]{24}$/.test(value.accountId) || typeof value.isOnboarded !== "boolean") throw Error("Invalid identity response");
    return value as { issuance: string; transitionId: string; accountId: string; isOnboarded: boolean; expiresAt?: number };
}

export function endCurrentSession(notice: string) {
    const id = sessionStore.getState().verifiedTransition;
    lock(notice);
    if (!id) return;
    denyVerified(id);
}

export function permitsSocketWork(scope: SessionScope) {
    if (!isCurrentSession(scope) || document.visibilityState === "hidden") return false;
    const id = sessionStore.getState().verifiedTransition;
    try {
        if (id && id !== blockedId && eligible()?.id === id) return true;
    } catch { /* Reconciliation handles storage denial and failure. */ }
    void reconcile();
    return false;
}

function denyVerified(id: string) {
    blockedId = id;
    try {
        if (readHead()?.id !== id) return;
        // A delayed failure cannot deny a later credential transition.
        rememberOfflinePurge(id);
        publishDenial(crypto.randomUUID(), id);
        retireOfflineStorage();
        resumeOfflinePurges();
        notify(id);
    } catch { storageFailure(id); }
}

function lockedNotice(record: RecordState | null) {
    if (!record) return undefined;
    if (record?.op === "logout") return record.phase === "confirmed"
        ? "You are signed out on this browser. The server confirmed sign-out."
        : "You are signed out on this browser. Server sign-out is unconfirmed. Sign in explicitly to continue.";
    if (record?.op === "delete") return record.phase === "confirmed" ? "Account deletion confirmed." : "Account deletion is unconfirmed.";
    return signInNotice;
}

export async function reconcile(force = false) {
    if (!attached) return;
    let controller: AbortController | undefined;
    let retained: SessionScope | null = null;
    try {
        const record = eligible();
        if (offlineOwner && record?.id !== offlineOwner.transitionId) retireOfflineStorage();
        resumeOfflinePurges();
        if (!record || blockedId === record.id || !navigator.locks) {
            lock(lockedNotice(readHead()));
            return;
        }
        const state = sessionStore.getState();
        if (state.verifiedTransition === record.id) {
            if (state.expiresAt !== null && state.expiresAt <= Date.now()) {
                endCurrentSession(signInNotice);
                return;
            }
            retained = captureSession();
        }
        if (document.visibilityState === "hidden") {
            if (!retained && state.status === "active") lock(signInNotice);
            return;
        }
        if (retained) {
            document.documentElement.setAttribute("data-private-visible", "");
            if (!force) return;
        }
        if (verifyingId === record.id) return;
        if (!retained) lock();
        controller = verification = new AbortController();
        verifyingId = record.id;
        if (!retained) sessionStore.setState({ status: "verifying" });
        const result = await identity(controller.signal);
        if (controller.signal.aborted || (retained && !isCurrentSession(retained))) return;
        try {
            if (eligible()?.id !== record.id) {
                if (retained) lock(signInNotice);
                return;
            }
        } catch { storageFailure(record.id); return; }
        if (!result || result.transitionId !== record.id || (retained &&
            (result.accountId !== retained.accountId || result.issuance !== retained.issuance))) {
            lock(signInNotice);
            denyVerified(record.id);
            return;
        }
        if (document.hidden && !retained) return;
        lastVerified = Date.now();
        if (retained) return;
        const nextOwner = { accountId: result.accountId, transitionId: record.id };
        retireOfflineStorage(nextOwner);
        offlineOwner = nextOwner;
        sessionStore.setState({ status: "active", verifiedTransition: record.id, accountId: result.accountId,
            issuance: result.issuance, expiresAt: typeof result.expiresAt === "number" && Number.isSafeInteger(result.expiresAt)
                ? result.expiresAt : null,
            onboarded: result.isOnboarded, generation: sessionStore.getState().generation + 1,
            controller: new AbortController(), notice: null, ambiguous: false });
        document.documentElement.setAttribute("data-private-visible", "");
    } catch {
        if (!controller && document.visibilityState === "hidden") return;
        if (!controller) storageFailure(blockedId ?? sessionStore.getState().verifiedTransition ?? "");
        else if (!controller.signal.aborted && !retained) {
            lock("Authentication is temporarily unavailable.");
            sessionStore.setState({ status: "unavailable" });
        }
    } finally {
        if (verification === controller) { verification = undefined; verifyingId = undefined; }
    }
}

export function mountCoordination() {
    attached = true;
    try { channel = new BroadcastChannel(namespace); } catch { /* Storage events also wake receivers. */ }
    if (channel) channel.onmessage = ({ data: payload }) => {
        if (typeof payload !== "string" || payload.length > 128) return;
        let data;
        try { data = JSON.parse(payload); } catch { return; }
        if (!data || Object.keys(data).length !== 3 || data.v !== 1 || !uuid(data.transitionId) ||
            !["changed", "storage-failed"].includes(data.kind)) return;
        if (data.kind === "storage-failed") {
            try { if (readHead()?.id === data.transitionId) blockedId = data.transitionId; } catch { lock(storageNotice); }
        }
        void reconcile();
    };
    const storage = (event: StorageEvent) => {
        if (event.key === null || event.key.startsWith(namespace)) void reconcile();
    };
    const resume = () => { void reconcile(navigator.onLine !== false && Date.now() - lastVerified >= 60000); };
    const online = () => {
        if (sessionStore.getState().status === "unavailable") void reconcile();
    };
    const hide = () => lock();
    const depart = () => { documentEpoch++; hide(); };
    const visibility = () => {
        if (document.visibilityState === "hidden") document.documentElement.removeAttribute("data-private-visible");
        else resume();
    };
    const show = (event: PageTransitionEvent) => { void reconcile(event.persisted); };
    window.addEventListener("storage", storage);
    window.addEventListener("focus", resume);
    window.addEventListener("online", online);
    window.addEventListener("pagehide", depart);
    window.addEventListener("pageshow", show);
    document.addEventListener("visibilitychange", visibility);
    resume();
    return () => {
        attached = false;
        documentEpoch++;
        channel?.close();
        channel = undefined;
        window.removeEventListener("storage", storage);
        window.removeEventListener("focus", resume);
        window.removeEventListener("online", online);
        window.removeEventListener("pagehide", depart);
        window.removeEventListener("pageshow", show);
        document.removeEventListener("visibilitychange", visibility);
        hide();
    };
}

async function verifyAttempt(record: RecordState, epoch: number, accountId?: string) {
    if (!ownsPending(record.id)) return false;
    const result = await identity();
    if (documentEpoch !== epoch || result?.transitionId !== record.id || (accountId && result.accountId !== accountId)) return false;
    return navigator.locks.request(namespace + "state", () => documentEpoch === epoch && commitEligible(record));
}

export async function credentialOperation(op: Operation,
    perform: (id: string, scope: SessionScope | null) => Promise<unknown>) {
    if (sessionStore.getState().transition) return false;
    const epoch = documentEpoch;
    const scope = captureSession();
    const previous = sessionStore.getState().verifiedTransition;
    lock();
    sessionStore.setState({ transition: true, notice: null, ambiguous: false });
    let id: string;
    try { id = crypto.randomUUID(); } catch {
        storageFailure(previous ?? "");
        sessionStore.setState({ transition: false });
        return false;
    }
    const record: RecordState = { v: 1, id, op, phase: "pending" };
    let persisted = false;
    let basis = previous;
    try {
        const prior = denials();
        const head = readHead();
        basis = head?.id ?? previous;
        if (!positive(op) && (!scope || previous !== head?.id || head?.phase !== "eligible")) {
            sessionStore.setState({ notice: signInNotice });
            return false;
        }
        if (head?.phase === "eligible") rememberOfflinePurge(head.id);
        publishDenial(id, positive(op) ? "1" : head?.id);
        persisted = true;
        retireOfflineStorage();
        notify(id);
        if (!navigator.locks) {
            invalidateHead();
            retire(prior);
            sessionStore.setState({ notice: "This browser cannot safely coordinate sign-in. Private access is locked." });
            return false;
        }
        return await navigator.locks.request(lockName, { ifAvailable: true }, async held => {
            await navigator.locks.request(namespace + "state", () => {
                if (epoch !== documentEpoch || readHead()?.id !== head?.id) throw Error(busyNotice);
                if (!held) {
                    // Coalesce earlier failed attempts only while this denial still exists.
                    // Preserve the owning operation's record and every later denial.
                    if (localStorage.getItem(namespace + "deny." + id)) {
                        retire(prior.filter(key => key !== namespace + "deny." + head?.id &&
                            (positive(op) || localStorage.getItem(key) === head?.id)));
                    }
                    throw Error(busyNotice);
                }
                writeRecord(record);
                retire(prior);
            });
            resumeOfflinePurges();
            if (!ownsPending(id)) throw Error(busyNotice);
            if (!positive(op) && (!scope || previous !== head?.id || head?.phase !== "eligible")) throw Error(signInNotice);
            if (op === "google" || op === "github") sessionStorage.setItem(oauthKey, id);
            let receipt: unknown;
            try {
                receipt = await perform(id, scope);
            } catch (error) {
                if (ownsPending(id)) {
                    writeRecord({ ...record, phase: "ambiguous" });
                    notify(id);
                }
                throw error;
            }
            if (epoch !== documentEpoch || !ownsPending(id)) return false;
            if (op === "google" || op === "github") return true;
            if (positive(op)) {
                const accountId = (receipt as { user?: { _id?: string } } | null)?.user?._id;
                if (typeof accountId !== "string" || !await verifyAttempt(record, epoch, accountId)) throw Error(signInNotice);
            } else {
                writeRecord({ ...record, phase: "confirmed" });
            }
            notify(id);
            sessionStore.setState({ notice: positive(op) ? null : lockedNotice({ ...record, phase: "confirmed" }) });
            return true;
        });
    } catch (error) {
        try {
            if (!persisted) { storageFailure(basis ?? id); return false; }
            if (!denials().some(key => key.endsWith(id))) return false;
            if (readHead()?.id === id) {
                // The denial remains even if this request reached the server.
                sessionStore.setState({ notice: positive(op) ? (error instanceof Error ? error.message : signInNotice)
                    : lockedNotice(record), ambiguous: true });
            } else sessionStore.setState({ notice: op === "logout" ? lockedNotice(record) : busyNotice });
        } catch { storageFailure(basis ?? id); }
        return false;
    } finally {
        sessionStore.setState({ transition: false });
        resumeOfflinePurges();
    }
}

let returning: { id: string; result: Promise<boolean> } | undefined;
export function finishOAuth(id: string | null) {
    if (!uuid(id)) return Promise.resolve(false);
    if (returning) return returning.id === id ? returning.result : Promise.resolve(false);
    // Defer until Strict Mode has completed its synchronous effect replay.
    const result = Promise.resolve().then(() => completeOAuth(id)).finally(() => { returning = undefined; });
    returning = { id, result };
    return result;
}

async function completeOAuth(id: string) {
    try {
        const epoch = documentEpoch;
        if (sessionStorage.getItem(oauthKey) !== id || !navigator.locks) return false;
        return await navigator.locks.request(lockName, { ifAvailable: true }, async held => {
            const record = readHead();
            if (!held || record?.id !== id || !["google", "github"].includes(record.op) || !ownsPending(id)) return false;
            if (!await verifyAttempt(record, epoch)) return false;
            sessionStorage.removeItem(oauthKey);
            notify(id);
            return true;
        });
    } catch { return false; }
}

