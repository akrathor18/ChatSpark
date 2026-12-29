"use client";

import { useRef, useState, type FormEvent } from "react";
import { useStore } from "zustand";
import { createMessageSubmission, type MessageSubmission } from "../utils/messageSubmission";
import { dismissOutboxEntry, enqueueOutboxMessage, outboxStore } from "../services/outbox";

export function MessageOutbox({ offlineTarget }: { offlineTarget?: { id: string; label: string } | null }) {
    const { entries, ready, notice, keyNotice } = useStore(outboxStore);
    const [draft, setDraft] = useState("");
    const [saving, setSaving] = useState(false);
    const previous = useRef<MessageSubmission | null>(null);
    const target = useRef(offlineTarget);
    target.current = offlineTarget;

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (!offlineTarget || !draft.trim() || saving) return;
        const content = draft.trim();
        const id = offlineTarget.id;
        const submission = previous.current?.conversationId === id && previous.current.content === content
            ? previous.current : createMessageSubmission(id, content);
        previous.current = submission;
        setSaving(true);
        try {
            if (await enqueueOutboxMessage(submission, () => target.current?.id === id)) {
                previous.current = null;
                setDraft(value => value.trim() === content ? "" : value);
            }
        } finally { setSaving(false); }
    }

    if (!offlineTarget && !entries.length && !notice) return null;
    return (
        <section aria-label="Message outbox" className={`shrink-0 space-y-2 overflow-y-auto border-b bg-card px-3 py-2 text-sm ${offlineTarget ? "" : "max-h-[min(13rem,30dvh)]"}`}>
            <h2 className="font-medium">Message outbox</h2>
            {offlineTarget && ready && (
                <form className="space-y-2" onSubmit={submit}>
                    <label className="block" htmlFor="offline-outgoing-message">Queue a new message to {offlineTarget.label}</label>
                    <textarea id="offline-outgoing-message" className="block w-full rounded-md border bg-background p-2"
                        value={draft} maxLength={10_000} onChange={event => setDraft(event.target.value)} />
                    <button type="submit" className="min-h-11 underline disabled:opacity-50" disabled={!ready || saving || !draft.trim()}>
                        {saving ? "Queuing…" : "Queue message"}
                    </button>
                </form>
            )}
            {offlineTarget && !ready && <p role="status">{keyNotice || "Connect to the internet before using offline sending."}</p>}
            {notice && <p role="status">{notice}</p>}
            {entries.map(entry => (
                <div key={entry.id} className="flex items-center justify-between gap-3">
                    <p role="status">
                        {new Date(entry.queuedAt).toLocaleTimeString()} · {entry.state === "queued" ? "Queued" :
                            entry.state === "sending" ? "Sending" : entry.state === "sent" ? "Sent" :
                                entry.failure ? "Failed" : "Unconfirmed"}
                        {entry.failure === "denied" ? " · Delivery is no longer authorized." :
                            entry.failure === "unrecoverable" ? " · This session cannot recover the message." :
                            entry.failure === "expired" ? " · The delivery key expired." :
                            entry.state === "failed" ? " · Delivery could not be confirmed." : ""}
                    </p>
                    {(entry.state === "sent" || entry.state === "failed") &&
                        <button type="button" className="min-h-11 underline" onClick={() => dismissOutboxEntry(entry.id)}>Dismiss</button>}
                </div>
            ))}
        </section>
    );
}
