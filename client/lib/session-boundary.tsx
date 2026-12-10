"use client";

import { useEffect, type ReactNode } from "react";
import { useStore } from "zustand";
import { acceptVerifiedAccount, reportVerificationUnavailable, sessionStore } from "./session";

export function SessionBoundary({ accountId, children }: { accountId?: string; children?: ReactNode }) {
    const { status, accountId: activeAccount, generation, transition, notice } = useStore(sessionStore);
    useEffect(() => {
        if (accountId) acceptVerifiedAccount(accountId);
        else reportVerificationUnavailable();
    }, [accountId]);

    if (status === "active" && accountId === activeAccount) {
        return <div key={generation} className="contents">{children}</div>;
    }
    if (transition || (generation === 0 && accountId)) return <p role="status">Verifying session…</p>;
    return (
        <div>
            <p role="status">{notice ?? (status === "unavailable" ? "Authentication is temporarily unavailable." : "Your session is locked.")}</p>
            <button type="button" onClick={() => window.location.reload()}>Verify session</button>
        </div>
    );
}
