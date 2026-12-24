import { isCurrentSession, sessionStore, type SessionScope } from "./session";
import { uuid } from "./transition-id";
import { eligible } from "./transition-record";

const databaseName = "chatspark-offline";
const schemaVersion = 3;
const metadataStores = ["conversations", "messages", "outbox"] as const;
const stores = [...metadataStores, "snapshots"] as const;

type Store = typeof stores[number];
type MetadataStore = typeof metadataStores[number];
type Rows = {
    conversations: { id: string; updatedAt: number };
    messages: { id: string; conversationId: string; createdAt: number };
    outbox: { id: string; conversationId: string; queuedAt: number; kind: "send-message" };
};

type Mutation = { [S in MetadataStore]: { store: S; put: Rows[S] } | { store: S; delete: string } }[MetadataStore];
type EncryptedSnapshot = { ciphertext: ArrayBuffer; iv: Uint8Array<ArrayBuffer>; snapshotId: string };
export type OutboxEntry = Rows["outbox"] & {
    issuance: string;
    state: "queued" | "sending" | "sent" | "failed";
    attempts: number;
    retryAt: number;
    expiresAt: number;
    sealed?: { ciphertext: ArrayBuffer; iv: Uint8Array<ArrayBuffer> };
    failure?: "denied" | "unrecoverable" | "expired";
};
export type OfflinePartition = { accountId: string; transitionId: string };
type StorageResult<T> = { ok: true; value: T } | { ok: false; reason: "session-changed" | "storage-failed" };

const mongoId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);
const timestamp = (value: number) => Number.isSafeInteger(value) && value >= 0;
const validId = (store: Store, id: string) => store === "outbox" ? uuid(id) : mongoId(id);
const storageFailed = { ok: false, reason: "storage-failed" } as const;
const sessionChanged = { ok: false, reason: "session-changed" } as const;

function recordForStorage(mutation: Extract<Mutation, { put: unknown }>) {
    // Copy an explicit allowlist, even when a structurally typed caller passes a wider object.
    switch (mutation.store) {
        case "conversations": {
            const { id, updatedAt } = mutation.put;
            if (mongoId(id) && timestamp(updatedAt)) return { id, updatedAt };
            break;
        }
        case "messages": {
            const { id, conversationId, createdAt } = mutation.put;
            if (mongoId(id) && mongoId(conversationId) && timestamp(createdAt)) return { id, conversationId, createdAt };
            break;
        }
        case "outbox": {
            const { id, conversationId, queuedAt, kind } = mutation.put;
            if (uuid(id) && mongoId(conversationId) && timestamp(queuedAt) && kind === "send-message") {
                return { id, conversationId, queuedAt, kind };
            }
        }
    }
    throw new TypeError("Invalid offline metadata");
}

function openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName, schemaVersion);
        let blocked = false;
        request.onblocked = () => {
            blocked = true;
            reject(new Error("Offline database upgrade is blocked"));
        };
        request.onerror = () => reject(request.error);
        request.onupgradeneeded = event => {
            if (blocked) {
                request.transaction?.abort();
                return;
            }
            for (const store of event.oldVersion < 1 ? stores : event.oldVersion < 2 ? ["snapshots"] : []) {
                const table = request.result.createObjectStore(store, { keyPath: ["accountId", "transitionId", "id"] });
                table.createIndex("account", "accountId");
                table.createIndex("partition", ["accountId", "transitionId"]);
            }
        };
        request.onsuccess = () => {
            const database = request.result;
            database.onversionchange = () => database.close();
            if (blocked) database.close();
            else resolve(database);
        };
    });
}

function transactionDone(transaction: IDBTransaction) {
    return new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error("Offline transaction aborted"));
    });
}

function offlinePartition(scope: SessionScope): OfflinePartition | null {
    if (!isCurrentSession(scope) || (typeof document !== "undefined" && document.visibilityState === "hidden")) return null;
    const transitionId = sessionStore.getState().verifiedTransition;
    try {
        return uuid(transitionId) && eligible()?.id === transitionId
            ? { accountId: scope.accountId, transitionId } : null;
    } catch { return null; }
}

async function runOfflineTransaction<T>(scope: SessionScope, tables: Store[], mode: IDBTransactionMode,
    queue: (transaction: IDBTransaction, owner: OfflinePartition) => () => T): Promise<StorageResult<T>> {
    const owner = offlinePartition(scope);
    if (!owner) return sessionChanged;
    const owns = () => offlinePartition(scope)?.transitionId === owner.transitionId;
    let database: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    let done: Promise<void> | undefined;
    const abort = () => {
        try { transaction?.abort(); } catch { /* The transaction has already settled. */ }
    };
    try {
        database = await openDatabase();
        if (!owns()) return sessionChanged;
        transaction = mode === "readwrite" && tables.includes("outbox")
            ? database.transaction(tables, mode, { durability: "strict" })
            : database.transaction(tables, mode);
        done = transactionDone(transaction);
        scope.signal.addEventListener("abort", abort, { once: true });
        const result = queue(transaction, owner);
        await done;
        return owns() ? { ok: true, value: result() } : sessionChanged;
    } catch {
        abort();
        await done?.catch(() => {});
        return owns() ? storageFailed : sessionChanged;
    } finally {
        scope.signal.removeEventListener("abort", abort);
        database?.close();
    }
}

export function initializeOfflineStorage(scope: SessionScope) {
    return runOfflineTransaction(scope, [...stores], "readwrite", (transaction, owner) => {
        for (const name of stores) {
            const table = transaction.objectStore(name);
            const request = table.index("account").openKeyCursor(owner.accountId);
            request.onsuccess = () => {
                if (offlinePartition(scope)?.transitionId !== owner.transitionId) {
                    transaction.abort();
                    return;
                }
                const cursor = request.result;
                if (cursor) {
                    const [, transitionId] = cursor.primaryKey as string[];
                    if (transitionId !== owner.transitionId) table.delete(cursor.primaryKey);
                    cursor.continue();
                }
            };
        }
        return () => undefined;
    });
}

export function readOfflineMetadata<S extends MetadataStore>(scope: SessionScope, store: S, id: string) {
    return runOfflineTransaction<Rows[S] | undefined>(scope, [store], "readonly", (transaction, owner) => {
        if (!validId(store, id)) throw new TypeError("Invalid offline record ID");
        const request = transaction.objectStore(store).get([owner.accountId, owner.transitionId, id]);
        return () => request.result === undefined ? undefined
            : recordForStorage({ store, put: request.result } as Extract<Mutation, { put: unknown }>) as Rows[S];
    });
}

export function writeEncryptedSnapshot(scope: SessionScope, snapshot: EncryptedSnapshot, owns: () => boolean) {
    return runOfflineTransaction(scope, ["snapshots"], "readwrite", (transaction, owner) => {
        if (!owns()) throw new Error("Snapshot no longer authorized");
        transaction.objectStore("snapshots").put({ ...owner, id: "latest", ...snapshot });
        return () => undefined;
    });
}

export function readEncryptedSnapshot(scope: SessionScope) {
    return runOfflineTransaction<EncryptedSnapshot | undefined>(scope, ["snapshots"], "readonly", (transaction, owner) => {
        const request = transaction.objectStore("snapshots").get([owner.accountId, owner.transitionId, "latest"]);
        return () => request.result;
    });
}

export function readOutbox(scope: SessionScope) {
    return runOfflineTransaction<OutboxEntry[]>(scope, ["outbox"], "readonly", (transaction, owner) => {
        const request = transaction.objectStore("outbox").index("partition").getAll([owner.accountId, owner.transitionId]);
        return () => request.result.filter(row => row.issuance === scope.issuance && uuid(row.id) && mongoId(row.conversationId) &&
            timestamp(row.queuedAt) && timestamp(row.retryAt) && timestamp(row.expiresAt) && timestamp(row.attempts) &&
            ["queued", "sending", "sent", "failed"].includes(row.state)).sort((a, b) => a.queuedAt - b.queuedAt || a.id.localeCompare(b.id));
    });
}

export function writeOutboxEntry(scope: SessionScope, entry: OutboxEntry, insert = false) {
    return runOfflineTransaction(scope, ["outbox"], "readwrite", (transaction, owner) => {
        if (!uuid(entry.id) || !mongoId(entry.conversationId) || entry.issuance !== scope.issuance ||
            entry.queuedAt >= entry.expiresAt) throw new Error("Invalid outbox entry");
        const { id, conversationId, queuedAt, issuance, state, attempts, retryAt, expiresAt, sealed, failure } = entry;
        const row = { ...owner, id, conversationId, queuedAt, kind: "send-message", issuance, state, attempts, retryAt, expiresAt,
            ...(sealed && { sealed: { ciphertext: sealed.ciphertext, iv: sealed.iv } }), ...(failure && { failure }) };
        const store = transaction.objectStore("outbox");
        if (insert) store.add(row);
        else store.put(row);
        return () => undefined;
    });
}

export function removeOutboxEntry(scope: SessionScope, id: string) {
    return runOfflineTransaction(scope, ["outbox"], "readwrite", (transaction, owner) => {
        if (!uuid(id)) throw new Error("Invalid outbox ID");
        transaction.objectStore("outbox").delete([owner.accountId, owner.transitionId, id]);
        return () => undefined;
    });
}

export async function deleteEncryptedSnapshot(owner: OfflinePartition, snapshotId: string) {
    let database: IDBDatabase | undefined;
    try {
        database = await openDatabase();
        const transaction = database.transaction("snapshots", "readwrite");
        const done = transactionDone(transaction);
        const table = transaction.objectStore("snapshots");
        const key = [owner.accountId, owner.transitionId, "latest"];
        const request = table.get(key);
        request.onsuccess = () => {
            if (request.result?.snapshotId === snapshotId) table.delete(key);
        };
        await done;
    } catch { /* With the in-memory key discarded, cleanup can wait for partition retirement. */ }
    finally { database?.close(); }
}

export function writeOfflineMetadata(scope: SessionScope, mutations: readonly Mutation[]) {
    const tables = [...new Set(mutations.map(mutation => mutation.store))];
    return runOfflineTransaction(scope, tables.length ? tables : [...stores], "readwrite", (transaction, owner) => {
        for (const mutation of mutations) {
            const table = transaction.objectStore(mutation.store);
            if ("put" in mutation) table.put({ ...recordForStorage(mutation), ...owner });
            else {
                if (!validId(mutation.store, mutation.delete)) throw new TypeError("Invalid offline record ID");
                table.delete([owner.accountId, owner.transitionId, mutation.delete]);
            }
        }
        return () => undefined;
    });
}

async function clearOfflineRows(transitionId: string, accountId?: string, canPurge?: () => boolean): Promise<StorageResult<void>> {
    let database: IDBDatabase | undefined;
    let transaction: IDBTransaction | undefined;
    let done: Promise<void> | undefined;
    try {
        if (!uuid(transitionId) || (accountId !== undefined && !mongoId(accountId))) return storageFailed;
        database = await openDatabase();
        if (canPurge && !canPurge()) return storageFailed;
        transaction = database.transaction([...stores], "readwrite");
        done = transactionDone(transaction);
        for (const name of stores) {
            const store = transaction.objectStore(name);
            const request = accountId === undefined
                ? store.index("partition").openKeyCursor()
                : store.index("partition").openKeyCursor([accountId, transitionId]);
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                if ((cursor.primaryKey as string[])[1] === transitionId) {
                    if (canPurge && !canPurge()) {
                        transaction?.abort();
                        return;
                    }
                    store.delete(cursor.primaryKey);
                }
                cursor.continue();
            };
        }
        await done;
        return { ok: true, value: undefined };
    } catch {
        try { transaction?.abort(); } catch { /* The transaction has already settled. */ }
        await done?.catch(() => {});
        return storageFailed;
    } finally {
        database?.close();
    }
}

// Cleanup capabilities can run after the owning session has been locked.
export function clearOfflinePartition({ accountId, transitionId }: OfflinePartition) {
    return clearOfflineRows(transitionId, accountId);
}

export function clearRetiredOfflineTransition(transitionId: string, canPurge: () => boolean) {
    return clearOfflineRows(transitionId, undefined, canPurge);
}
