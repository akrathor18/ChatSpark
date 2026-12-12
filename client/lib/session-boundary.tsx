"use client";

import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { useStore } from "zustand";
import { mountCoordination, reconcile } from "./browser-session";
import { sessionStore } from "./session";

export function SessionLifecycle() {
    useEffect(mountCoordination, []);
    return null;
}

export function SessionBoundary({ onboarding = false, children }: { onboarding?: boolean; children: ReactNode }) {
    const { status, generation, onboarded, notice } = useStore(sessionStore);
    const redirect = status === "active" && onboarding === onboarded;
    useEffect(() => {
        if (redirect) window.location.replace(onboarded ? "/chat" : "/onboarding");
    }, [redirect, onboarded]);
    if (status === "active" && !redirect) return <div data-private-root key={generation} className="contents">{children}</div>;
    return <div><p role="status">{notice ?? "Verifying session…"}</p>
        {status === "unavailable" && <button onClick={() => void reconcile(true)}>Retry verification</button>}
        {status === "locked" && <Link href="/sign-in">Sign in</Link>}</div>;
}
