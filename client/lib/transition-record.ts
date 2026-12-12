import { uuid } from "./transition-id";

export const namespace = "chatspark.session.v1.";
const head = namespace + "head";
const deny = namespace + "deny.";
export type Operation = "login" | "register" | "google" | "github" | "logout" | "delete" | "ended";
type Phase = "pending" | "eligible" | "confirmed" | "ambiguous";
export type RecordState = { v: 1; id: string; op: Operation; phase: Phase };
const operations = new Set(["login", "register", "google", "github", "logout", "delete", "ended"]);
export const positive = (op: Operation) => ["login", "register", "google", "github"].includes(op);

export function readHead(): RecordState | null {
    const raw = localStorage.getItem(head);
    if (raw === null) return null;
    if (raw.length > 200) throw Error("Invalid session record");
    const record = JSON.parse(raw);
    if (!record || Object.keys(record).length !== 4 || record.v !== 1 || !uuid(record.id) ||
        !operations.has(record.op) || !["eligible", "confirmed", "pending", "ambiguous"].includes(record.phase) ||
        (record.phase === "eligible" && !positive(record.op)) ||
        (record.phase === "confirmed" && positive(record.op))) throw Error("Invalid session record");
    return record;
}

export function denials(target?: string) {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(deny)) {
            const value = localStorage.getItem(key);
            if (!uuid(key.slice(deny.length)) || (value !== "1" && !uuid(value))) throw Error("Invalid denial record");
            if (!target || value === "1" || value === target) keys.push(key);
        }
    }
    return keys;
}

export function eligible() {
    const record = readHead();
    return record?.phase === "eligible" && !denials(record.id).length ? record : null;
}

export function publishDenial(id: string, target = "1") {
    localStorage.setItem(deny + id, target);
}

export function invalidateHead() {
    localStorage.removeItem(head);
}

export function writeRecord(record: RecordState) {
    localStorage.setItem(head, JSON.stringify(record));
}

// Only the operation lock owner retires denials observed at explicit initiation.
// A concurrent denial has its own key and survives this cleanup.
export function retire(keys: string[]) {
    for (const key of keys) localStorage.removeItem(key);
}

export function ownsPending(id: string) {
    const record = readHead();
    const keys = denials();
    return record?.id === id && record.phase === "pending" && keys.length === 1 && keys[0] === deny + id;
}

export function commitEligible(record: RecordState) {
    if (!ownsPending(record.id)) return false;
    writeRecord({ ...record, phase: "eligible" });
    localStorage.removeItem(deny + record.id);
    return eligible()?.id === record.id;
}

