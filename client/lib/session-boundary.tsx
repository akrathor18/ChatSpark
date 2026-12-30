"use client";

import Link from "next/link";
import { Sparkles } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { useStore } from "zustand";
import { mountCoordination, reconcile } from "./browser-session";
import { sessionStore } from "./session";
import ChatSkeleton from "@/features/chat/components/chat-skeleton";

export function SessionLifecycle() {
    useEffect(mountCoordination, []);
    return null;
}

export function SessionBoundary({ onboarding = false, chat = false, children }: { onboarding?: boolean; chat?: boolean; children: ReactNode }) {
    const { status, generation, onboarded, notice, transition } = useStore(sessionStore);
    const redirect = status === "active" && onboarding === onboarded;
    useEffect(() => {
        if (redirect) window.location.replace(onboarded ? "/chat" : "/onboarding");
        else if (status === "locked" && generation > 0 && !transition) window.location.replace("/sign-in");
    }, [redirect, onboarded, status, generation, transition]);
    if (status === "active" && !redirect) return <div data-private-root key={generation} className="contents">{children}</div>;
    const locked = status === "locked" && (generation > 0 || !!notice);
    const actions = <>
        {status === "unavailable" && <button className="text-sm text-primary underline" onClick={() => void reconcile(true)}>Try again</button>}
        {status === "locked" && <Link className="text-sm text-primary underline" href="/sign-in">Sign in</Link>}
    </>;
    if (chat) return (
        <main className="relative" data-session-shell>
            <ChatSkeleton />
            {(notice || status === "locked" || status === "unavailable") && (
                <div role="status" className="absolute inset-x-4 bottom-4 flex items-center justify-between gap-3 rounded-md border bg-background p-3 text-sm md:right-auto md:w-72">
                    {(notice || locked) && <span>{notice ?? "Sign in to open your chats."}</span>}
                    {actions}
                </div>
            )}
        </main>
    );
    return (
        <main className="grid min-h-[100dvh] place-items-center bg-background p-6 text-center">
            <div className="flex max-w-sm flex-col items-center gap-3">
                <div className="grid size-12 place-items-center rounded-xl bg-gradient-to-br from-primary to-primary/70 shadow-lg shadow-primary/20">
                    <Sparkles aria-hidden="true" className="size-6 text-primary-foreground" />
                </div>
                <h1 className="font-semibold">ChatSpark</h1>
                {(notice || locked) && <p role="status" className="text-sm text-muted-foreground">{notice ?? "Sign in to continue."}</p>}
                {actions}
            </div>
        </main>
    );
}
