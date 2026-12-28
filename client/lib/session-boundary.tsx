"use client";

import Link from "next/link";
import { Sparkles } from "lucide-react";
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
    return (
        <main className="grid min-h-[100dvh] place-items-center bg-background p-6 text-center">
            <div className="flex max-w-sm flex-col items-center gap-3">
                <div className="grid size-12 place-items-center rounded-xl bg-gradient-to-br from-primary to-primary/70 shadow-lg shadow-primary/20">
                    <Sparkles aria-hidden="true" className="size-6 text-primary-foreground" />
                </div>
                <h1 className="font-semibold">ChatSpark</h1>
                <p role="status" className="text-sm text-muted-foreground">{notice ??
                    (status === "locked" && generation > 0 ? "Sign in to open your chats." : "Verifying session…")}</p>
                {status === "unavailable" && <button className="text-sm text-primary underline" onClick={() => void reconcile(true)}>Try again</button>}
                {status === "locked" && <Link className="text-sm text-primary underline" href="/sign-in">Sign in</Link>}
            </div>
        </main>
    );
}
