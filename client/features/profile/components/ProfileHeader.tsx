"use client"

import { ArrowLeft, Sparkles } from "lucide-react"

export function ProfileHeader({ onBack }: { onBack: () => boolean }) {
  return (
    <header className="border-b bg-sidebar pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex min-h-16 max-w-[1200px] items-center justify-between gap-2 px-3 sm:px-6 lg:px-8">
        <span className="flex items-center gap-2.5 text-xl font-semibold tracking-[-.045em]">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-background"><Sparkles size={17} /></span>
          ChatSpark
        </span>
        {/* The settings form uses beforeunload for browser navigation. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/chat" onClick={event => { if (!onBack()) event.preventDefault() }}
          className="flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm text-foreground/75 hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <ArrowLeft size={16} /> Back to chat
        </a>
      </div>
    </header>
  )
}
