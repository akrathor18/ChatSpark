"use client"

import { cn } from "@/lib/utils"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Search, Sparkles, Settings, X, MoreHorizontal, Trash2, ShieldBan, MessageSquare } from "lucide-react"
import { useState } from "react"
import { formatConversationTime } from "../utils/formatMessageTime"

export interface Conversation {
  conversationId: string
  type: "direct" | "group"
  user: { _id: string; name: string; username?: string; email: string; avatar?: string; lastSeen?: string } | null
  lastMessage?: string
  lastMessageAt?: string
  unreadCount?: number
  isOnline?: boolean
  isBlocked?: boolean
}

export function ConversationList({ conversations, selectedId, onSelect, onDelete, newChatButton, user, status }: {
  conversations: Conversation[]
  selectedId: string | null
  onSelect: (id: string) => void
  onDelete: (id: string) => void
  newChatButton: React.ReactNode
  user: { name: string; username?: string; avatar?: string }
  status?: React.ReactNode
}) {
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase().replace(/^@/, "")
  const filtered = conversations.filter(({ user }) => !query ||
    user?.name?.toLowerCase().includes(query) || user?.username?.toLowerCase().includes(query))

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar">
      <header className="shrink-0 border-b border-sidebar-border px-3 pb-3 pt-3 sm:px-4">
        <div className="flex min-h-10 items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-lg bg-primary text-background"><Sparkles size={17} /></span>
          <span className="text-xl font-semibold tracking-[-.045em]">ChatSpark</span>
          <div className="ml-auto">{status}</div>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold tracking-[-.04em]">Messages</h1>
          {newChatButton}
        </div>
        <div className="mt-2 flex min-h-11 items-center gap-2 rounded-lg border bg-input pl-3 focus-within:border-ring">
          <Search size={17} className="shrink-0 text-foreground/65" />
          <input type="text" aria-label="Search conversations" placeholder="Find a conversation" value={search}
            onChange={event => setSearch(event.target.value)} autoComplete="off"
            className="min-h-11 min-w-0 flex-1 bg-transparent pr-2 text-base outline-none placeholder:text-foreground/60 md:text-sm" />
          {search && <button type="button" aria-label="Clear conversation search" onClick={() => setSearch("")}
            className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring"><X size={16} /></button>}
        </div>
      </header>
      <nav aria-label="Conversations" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-3">
        {filtered.length ? <ul className="space-y-1">
          {filtered.map(({ conversationId, user: peer, lastMessage, lastMessageAt, unreadCount = 0, isOnline, isBlocked }) => {
            const name = peer?.name ?? "Conversation"
            const selected = selectedId === conversationId
            return (
              <li key={conversationId} className={cn("relative rounded-xl border border-transparent hover:bg-secondary",
                selected && "border-primary/25 bg-primary/10 hover:bg-primary/15")}>
                <button type="button" data-conversation={conversationId} aria-current={selected ? "true" : undefined}
                  onClick={() => onSelect(conversationId)}
                  className="flex min-h-[68px] w-full items-center gap-3 rounded-xl py-2 pl-2.5 pr-12 text-left focus-visible:outline-2 focus-visible:outline-ring">
                  <span className="relative shrink-0">
                    <Avatar className="size-10 rounded-xl border border-primary/15">
                      <AvatarImage src={peer?.avatar} alt="" />
                      <AvatarFallback className="rounded-xl bg-primary/10 text-sm font-semibold text-primary">{name.slice(0, 2).toUpperCase()}</AvatarFallback>
                    </Avatar>
                    {isOnline && <span role="img" aria-label="Active now" className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-sidebar bg-online" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{peer?.username ? "@" + peer.username : name}</span>
                      {isBlocked && <ShieldBan size={14} aria-label="Blocked" className="shrink-0 text-foreground/65" />}
                      {lastMessageAt && <time dateTime={lastMessageAt} className="shrink-0 text-[11px] text-foreground/65">{formatConversationTime(lastMessageAt)}</time>}
                    </span>
                    <span className="mt-1 flex items-center justify-between gap-2">
                      <span className={cn("min-w-0 truncate text-[13px] text-foreground/65", unreadCount > 0 && "font-medium text-foreground")}>{lastMessage ?? "No messages yet"}</span>
                      {unreadCount > 0 && <span aria-label={unreadCount + " unread messages"}
                        className="grid min-h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold text-background">{unreadCount > 99 ? "99+" : unreadCount}</span>}
                    </span>
                  </span>
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger aria-label={"Conversation options for " + name}
                    className="absolute inset-y-0 right-0 my-auto grid size-11 place-items-center rounded-lg text-foreground/65 hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                    <MoreHorizontal size={17} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => onDelete(conversationId)} className="min-h-11"><Trash2 /> Delete Chat</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            )
          })}
        </ul> : (
          <div className="grid justify-items-center gap-2 px-3 py-10 text-center">
            {query ? <Search size={20} className="text-primary" /> : <MessageSquare size={20} className="text-primary" />}
            <p className="font-medium">{query ? "No matching conversations" : "No conversations yet"}</p>
            <p className="text-sm text-foreground/65">{query ? "Try a different name or username." : "Use New chat to find someone on ChatSpark."}</p>
          </div>
        )}
      </nav>
      {/* Full document navigation lets the settings form protect browser Back and reload. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/profile" aria-label="Open settings" className="shrink-0 border-t border-sidebar-border p-2 sm:p-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <span className="flex min-h-11 items-center gap-3 rounded-lg px-2 hover:bg-secondary">
          <Avatar className="size-9 rounded-lg">
            <AvatarImage src={user.avatar} alt="" />
            <AvatarFallback className="rounded-lg bg-secondary text-xs">{user.name?.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{user.name}</span>
            <span className="block truncate text-xs text-foreground/65">Settings</span>
          </span>
          <Settings size={17} className="text-foreground/70" />
        </span>
      </a>
    </div>
  )
}
