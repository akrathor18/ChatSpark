"use client"
import { captureSession, isCurrentSession, sessionTimeout } from "@/lib/session";

import { useMemo, memo, useState, useRef, useEffect, useLayoutEffect } from "react"
import dynamic from "next/dynamic"
import { useTheme } from "next-themes"
import { Theme } from "emoji-picker-react"
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

import {
  MoreHorizontal,
  Smile,
  Send,
  Check,
  CheckCheck,
  CircleAlert,
  CircleHelp,
  Download,
  Sparkles,
  ArrowLeft,
  Clock,
  Trash2,
  ShieldBan,
  ShieldCheck,
  Undo2,
} from "lucide-react"
import { cn } from "@/lib/utils"
import type { Message, ChatUser } from "../containers/ChatContainer"
import { useConversationStore } from "../store/useConversationStore"
import { useMessageStore } from "../store/useMessageStore"
import { usePrependAnchor } from "../hooks/usePrependAnchor"
import { MessageContent, detectRawCode } from "./message-content"
import { DateSeparator } from "./date-separator"
import { isDifferentDay, getDateLabel, formatLastSeen } from "../utils/formatMessageTime"
import NoMessage from "./no-message"
import { MessageContextMenu } from "./message-context-menu"
import { ReplyPreviewBar } from "./reply-preview-bar"

import ChatWindowSkeleton from "./chatWindow-skeleton"
import styles from "./chat-workspace.module.css"

const EmojiPicker = dynamic(() => import("emoji-picker-react"), { ssr: false })

function canGroup(first: Message | undefined, second: Message | undefined) {
  return Boolean(first && second && !first.isUnsent && !second.isUnsent && first.isSent === second.isSent &&
    first.senderId === second.senderId && !isDifferentDay(first.createdAt, second.createdAt) &&
    Math.abs(Date.parse(second.createdAt) - Date.parse(first.createdAt)) <= 5 * 60_000)
}

interface ChatWindowLayoutProps {
  user: ChatUser | null
  messages: Message[]
  inputValue: string
  setInputValue: (value: string) => void
  virtuosoRef: React.RefObject<VirtuosoHandle | null>
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  onSend: () => void
  deliveryReady: boolean
  historyReady: boolean
  emptyConfirmed: boolean
  isSubmitting: boolean
  deliveryNotice: string
  sendIssue?: string
  onInputChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void
  onKeyDown: (e: React.KeyboardEvent) => void
  onBack?: () => void
  onDeleteChat?: () => void
  offlineSnapshotAction?: { label: string; run: () => void; disabled?: boolean }
  onLoadOlder?: () => void
  isLoadingOlder?: boolean
  hasMore?: boolean
  olderHistoryError?: string | null
  historyError?: string | null
  onRetryHistory: () => void
  firstItemIndex: number
  onAtBottomChange: (atBottom: boolean) => void
  isLoading?: boolean
  isBlockedByMe?: boolean
  isBlockedMe?: boolean
  onBlockUser?: () => void
  onUnblockUser?: () => void
  replyingTo?: Message | null
  onReply?: (message: Message) => void
  onCancelReply?: () => void
  onCopyMessage?: (content: string) => void
  onUnsendMessage?: (messageId: string) => void
  onDeleteMessage?: (messageId: string) => void
  onMessageInfo?: (messageId: string) => void
  onEditMessage?: (messageId: string, newContent: string) => Promise<void>
}

export function ChatWindow({
  user,
  messages,
  inputValue,
  virtuosoRef,
  inputRef,
  onSend,
  deliveryReady,
  historyReady,
  emptyConfirmed,
  isSubmitting,
  deliveryNotice,
  sendIssue,
  onInputChange,
  onKeyDown,
  onBack,
  onDeleteChat,
  offlineSnapshotAction,
  onLoadOlder,
  isLoadingOlder,
  hasMore,
  olderHistoryError,
  historyError,
  onRetryHistory,
  firstItemIndex,
  onAtBottomChange,
  isLoading,
  setInputValue,
  isBlockedByMe,
  isBlockedMe,
  onBlockUser,
  onUnblockUser,
  replyingTo,
  onReply,
  onCancelReply,
  onCopyMessage,
  onUnsendMessage,
  onDeleteMessage,
  onMessageInfo,
  onEditMessage,
}: ChatWindowLayoutProps) {
  const { typingUsers, selectedConversationId } = useConversationStore()
  const { resolvedTheme } = useTheme()
  const scrollerRef = usePrependAnchor(selectedConversationId, firstItemIndex, virtuosoRef)
  const positions = useRef(new Map<string, { id: string; offset: number }>())
  const tail = useRef(true)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const remembered = selectedConversationId ? positions.current.get(selectedConversationId) : undefined
  const rememberedIndex = remembered ? messages.findIndex(message => message.id === remembered.id) : -1
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input || CSS.supports("field-sizing", "content")) return
    input.style.height = "auto"
    input.style.height = input.scrollHeight + "px"
  }, [inputValue, inputRef, user, isBlockedByMe, isBlockedMe])

  const isOtherTyping = useMemo(() => {
    if (!selectedConversationId) return false
    const typers = typingUsers[selectedConversationId] || {}
    return Object.keys(typers).length > 0
  }, [typingUsers, selectedConversationId])

  if (!user) {
    if (selectedConversationId) return (
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex shrink-0 items-center gap-3 border-b bg-card px-3 py-2">
          <Button variant="ghost" size="icon" aria-label="Back to conversations" onClick={onBack} className="size-11 md:hidden"><ArrowLeft /></Button>
          <span role="status" className="text-sm">{historyError || "Opening conversation…"}</span>
        </header>
        {historyError ? <Button className="m-auto min-h-11" onClick={onRetryHistory}>Retry loading history</Button> : <ChatWindowSkeleton />}
      </div>
    )
    return (
      <div className={styles.welcome}>
        <div className="m-auto">
          <span className="mx-auto grid size-14 place-items-center rounded-xl border border-primary/25 bg-primary/10 text-primary"><Sparkles size={25} /></span>
          <h2 className="mt-5 text-3xl font-semibold tracking-[-.045em]">Your conversations</h2>
          <p className="mt-2 text-sm text-foreground/70">Choose a conversation or start a new chat.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header */}
      <header className="z-10 flex min-h-16 shrink-0 items-center justify-between gap-2 border-b bg-card px-2 py-2 sm:px-5">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {onBack && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onBack}
              aria-label="Back to conversations"
              className="size-11 shrink-0 rounded-lg text-foreground/75 md:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
          )}
          <div className="relative shrink-0">
            <Avatar className="size-10 rounded-xl border border-primary/20">
              <AvatarImage src={user.avatar} alt="" />
              <AvatarFallback className="rounded-xl bg-primary/10 text-sm font-semibold text-primary">
                {user.name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            {user.isOnline && (
              <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card bg-online" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold sm:text-base">
              {user.name}
            </h2>
            <p className="flex items-center gap-1.5 text-xs text-foreground/75">
              {user.isOnline && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-online" />}
              <span className="truncate">
                {user.isOnline ? "Active now" : user.lastSeen ? formatLastSeen(user.lastSeen) : user.username ? `@${user.username}` : ""}
              </span>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Conversation options" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-11 rounded-lg text-foreground/75")}>
              <MoreHorizontal className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {offlineSnapshotAction && (
                <DropdownMenuItem className="min-h-11" onClick={offlineSnapshotAction.run} disabled={offlineSnapshotAction.disabled}>
                  <Download className="mr-2 size-4" />
                  {offlineSnapshotAction.label}
                </DropdownMenuItem>
              )}
              {isBlockedByMe ? (
                <DropdownMenuItem
                  onClick={onUnblockUser}
                  className="min-h-11 cursor-pointer"
                >
                  <ShieldCheck className="mr-2 h-4 w-4" />
                  Unblock User
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  onClick={onBlockUser}
                  className="min-h-11 cursor-pointer"
                >
                  <ShieldBan className="mr-2 h-4 w-4" />
                  Block User
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={onDeleteChat}
                className="min-h-11 cursor-pointer"
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Delete Chat
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Messages */}
      <div className="relative min-h-0 min-w-0 flex-1">
        {messages.length === 0 ? (
          historyError ? (
            <div className="grid h-full place-content-center justify-items-center gap-2 overflow-y-auto p-3 text-center text-sm text-foreground/75">
              <p role="alert">{historyError}</p>
              <Button variant="outline" className="min-h-11" onClick={onRetryHistory}>Retry loading history</Button>
            </div>
          ) : isLoading || !historyReady ? <ChatWindowSkeleton /> :
            emptyConfirmed ? <NoMessage user={user} hasDraft={!!inputValue.trim()} onStart={isBlockedByMe || isBlockedMe ? undefined : text => {
              setInputValue(text)
              inputRef.current?.focus()
            }} /> :
              <div className="grid h-full place-content-center gap-2 text-center text-sm text-foreground/75">
                <p>No messages to display.</p>
                <Button variant="outline" className="min-h-11" onClick={onRetryHistory}>Refresh history</Button>
              </div>
        ) : (
          <Virtuoso
            key={selectedConversationId}
            ref={virtuosoRef}
            scrollerRef={scrollerRef}
            style={{ height: "100%" }}
            data={messages}
            computeItemKey={(_index, message) => message.renderKey ?? message.id}
            increaseViewportBy={{ top: 300, bottom: 300 }}
            initialTopMostItemIndex={remembered && rememberedIndex >= 0 ?
              { index: rememberedIndex, align: "start", offset: remembered.offset } : Math.max(0, messages.length - 1)}
            followOutput={() => tail.current ? (window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth") : false}
            atBottomStateChange={atBottom => {
              tail.current = atBottom
              onAtBottomChange(atBottom)
              if (atBottom && selectedConversationId) positions.current.delete(selectedConversationId)
            }}
            onScroll={event => {
              const element = event.currentTarget
              if (!selectedConversationId || !(element instanceof HTMLElement) || tail.current) return
              const top = element.getBoundingClientRect().top
              for (const row of element.querySelectorAll<HTMLElement>("[data-message-id]")) {
                if (!row.dataset.messageId || row.getBoundingClientRect().bottom <= top + 2) continue
                const item = row.closest("[data-item-index]") ?? row
                positions.current.set(selectedConversationId, { id: row.dataset.messageId, offset: top - item.getBoundingClientRect().top })
                break
              }
            }}
            alignToBottom
            startReached={() => {
              if (hasMore && !isLoadingOlder && !olderHistoryError && !historyError) onLoadOlder?.();
            }}
            itemContent={(index, message) => {
              const arrayIndex = index - firstItemIndex
              const prev = messages[arrayIndex - 1]
              const next = messages[arrayIndex + 1]
              const showDateSeparator = isDifferentDay(
                prev?.createdAt,
                message.createdAt
              )

              return (
                <>
                  {showDateSeparator && (
                    <DateSeparator label={getDateLabel(message.createdAt)} />
                  )}
                  <MessageItem
                    conversationId={selectedConversationId!}
                    message={message}
                    prevSame={canGroup(prev, message)}
                    nextSame={canGroup(message, next)}
                    isLast={arrayIndex === messages.length - 1}
                    onReply={onReply}
                    onCopy={onCopyMessage}
                    onInfo={onMessageInfo}
                    onUnsend={deliveryReady ? onUnsendMessage : undefined}
                    onDelete={onDeleteMessage}
                    onEditMessage={onEditMessage}
                  />
                </>
              )
            }}

            components={{
              Header: () => (
                <div className="flex h-10 items-center justify-center">
                  {isLoadingOlder && (
                    <div role="status" className="flex items-center gap-2 text-xs text-foreground/70">
                      <Clock className="h-3 w-3 motion-safe:animate-pulse" />
                      <span>Loading history...</span>
                    </div>
                  )}
                  {olderHistoryError && !isLoadingOlder && (
                    <button type="button" className="min-h-10 px-2 text-xs text-foreground/75 underline"
                      title={olderHistoryError} onClick={onLoadOlder}>
                      Retry loading older messages
                    </button>
                  )}
                </div>
              ),
              Footer: () => (
                <div className="pb-2">
                  {isOtherTyping && (
                    <div className="mt-1 px-4 flex justify-start">
                      <div className="flex flex-col items-start">
                        <div className="rounded-2xl rounded-bl-md bg-secondary px-4 py-3 shadow-sm ring-1 ring-border/40">
                          <div role="status" className="flex items-center gap-1.5 text-xs font-medium text-foreground/75">
                            {user.name} is typing…
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ),
            }}
            firstItemIndex={firstItemIndex}
          />
        )}
      </div>

      {/* Input / Blocked Banner */}
      {isBlockedByMe ? (
        <div className={`${styles.composer} z-10 shrink-0 border-t bg-card p-2 sm:px-5`}>
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-destructive/5 border border-destructive/20 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <ShieldBan className="h-4 w-4 text-destructive shrink-0" />
              <span className="text-sm text-muted-foreground">
                You blocked this user
              </span>
            </div>
            <Button
              onClick={onUnblockUser}
              variant="ghost"
              size="sm"
              className="min-h-11 px-3 text-sm font-medium text-primary hover:bg-primary/10 hover:text-primary"
            >
              Unblock
            </Button>
          </div>
        </div>
      ) : isBlockedMe ? (
        <div className={`${styles.composer} z-10 shrink-0 border-t bg-card p-2 sm:px-5`}>
          <div className="flex items-center gap-2.5 rounded-2xl bg-secondary/80 border border-border px-4 py-3">
            <ShieldBan className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="text-sm text-muted-foreground">
              You can&apos;t send messages to this user
            </span>
          </div>
        </div>
      ) : (
        <div className={`${styles.composer} z-10 shrink-0 border-t bg-card p-2 sm:px-5`}>
          {sendIssue && <p role="alert" className="mb-2 text-xs text-foreground">{sendIssue}</p>}
          {!deliveryReady && !sendIssue && <p role="status" className="mb-1 text-xs text-foreground/75">{deliveryNotice}</p>}
          {/* Reply preview bar */}
          {replyingTo && (
            <ReplyPreviewBar
              message={replyingTo}
              onCancel={() => onCancelReply?.()}
            />
          )}
          <div className="mx-auto flex max-w-5xl items-end gap-1.5 rounded-xl border border-foreground/20 bg-input p-1.5 focus-within:border-ring">
            <textarea
              ref={inputRef}
              value={inputValue}
              onChange={onInputChange}
              onKeyDown={onKeyDown}
              aria-label="Message"
              placeholder="Type a message..."
              rows={1}
              className="min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2.5 text-base leading-6 text-foreground outline-none placeholder:text-foreground/65"
            />
            <div className="flex shrink-0 items-center gap-1">
              <DropdownMenu open={emojiOpen} onOpenChange={setEmojiOpen}>
                <DropdownMenuTrigger aria-label="Choose an emoji" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-11 rounded-lg text-foreground/75")}>
                  <Smile className="h-4 w-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end" className="p-0 border-none bg-transparent shadow-none w-auto">
                  <div onKeyDown={(e) => e.stopPropagation()}>
                    <EmojiPicker
                      onEmojiClick={(emojiData) => {
                        setInputValue(inputValue + emojiData.emoji)
                        setEmojiOpen(false)
                      }}
                      theme={resolvedTheme === "light" ? Theme.LIGHT : Theme.DARK}
                      width="min(320px, calc(100vw - 24px))"
                      height="min(360px, 52dvh)"
                      autoFocusSearch={false}
                    />
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                onClick={onSend}
                disabled={!inputValue.trim() || !deliveryReady || isSubmitting}
                aria-label={isSubmitting ? "Submitting message" : "Send message"}
                title={deliveryReady ? "Send message" : deliveryNotice}
                size="icon"
                className="size-11 rounded-lg bg-primary text-background hover:bg-primary/90 disabled:bg-secondary disabled:text-foreground/65 disabled:opacity-100"
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const MessageItem = memo(({
  conversationId,
  message,
  prevSame,
  nextSame,
  isLast,
  onReply,
  onCopy,
  onInfo,
  onUnsend,
  onDelete,
  onEditMessage,
}: {
  conversationId: string;
  message: Message;
  prevSame: boolean;
  nextSame: boolean;
  isLast: boolean;
  onReply?: (message: Message) => void;
  onCopy?: (content: string) => void;
  onInfo?: (messageId: string) => void;
  onUnsend?: (messageId: string) => void;
  onDelete?: (messageId: string) => void;
  onEditMessage?: (messageId: string, newContent: string) => Promise<void>;
}) => {
  const { isCode } = useMemo(() => detectRawCode(message.isUnsent ? "" : (message.content || "")), [message.content, message.isUnsent])

  // ── Inline edit state ──
  const editingTarget = useConversationStore(state => state.editingMessage?.conversationId === conversationId &&
    state.editingMessage.messageId === message.id ? state.editingMessage : null)
  const isEditing = Boolean(editingTarget && !message.isUnsent)
  const [editContent, setEditContent] = useState(() => isEditing ? message.content : "")
  const [isSaving, setIsSaving] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const editInputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!isEditing) {
      setEditContent("")
      setEditError(null)
      setIsSaving(false)
    }
  }, [isEditing])

  // Auto-focus textarea when edit mode opens
  useEffect(() => {
    if (isEditing) {
      return sessionTimeout(captureSession(), () => {
        if (editInputRef.current) {
          editInputRef.current.focus()
          editInputRef.current.setSelectionRange(
            editInputRef.current.value.length,
            editInputRef.current.value.length
          )
        }
      }, 50)
    }
  }, [isEditing])

  const handleStartEdit = () => {
    if (message.isUnsent || !isCurrentSession(captureSession())) return
    const canonical = useMessageStore.getState().messages[conversationId]?.find(row => row._id === message.id)
    if (!canonical || canonical.isUnsent) return
    useConversationStore.getState().setEditingMessage({ conversationId, messageId: message.id })
    if (useConversationStore.getState().editingMessage?.conversationId !== conversationId ||
      useConversationStore.getState().editingMessage?.messageId !== message.id) return
    setEditContent(canonical.content || "")
    setEditError(null)
    setIsSaving(false)
  }

  const handleCancelEdit = () => {
    setEditContent("")
    setEditError(null)
    if (useConversationStore.getState().editingMessage === editingTarget) useConversationStore.getState().setEditingMessage(null)
  }

  const handleSaveEdit = async () => {
    if (isSaving) return
    const trimmed = editContent.trim()
    if (!trimmed) {
      setEditError("Message cannot be empty.")
      return
    }
    // Skip API call if nothing changed
    if (trimmed === (message.content || "").trim()) {
      handleCancelEdit()
      return
    }
    const scope = captureSession()
    const ownsEdit = () => isCurrentSession(scope) && editingTarget !== null &&
      useConversationStore.getState().editingMessage === editingTarget
    if (!ownsEdit() || message.isUnsent) return
    setIsSaving(true)
    setEditError(null)
    try {
      await onEditMessage?.(message.id, trimmed)
      if (!ownsEdit()) return
      handleCancelEdit()
    } catch {
      if (ownsEdit()) setEditError("Failed to update message. Please try again.")
    } finally {
      if (ownsEdit()) setIsSaving(false)
    }
  }

  return (
    <div
      data-message-id={message.id}
      className={cn(
        "mx-auto flex max-w-6xl px-3 sm:px-6",
        message.isSent ? "justify-end" : "justify-start",
        prevSame ? "pt-0.5" : "pt-2"
      )}
    >
      <div
        className={cn(
          "flex min-w-0 max-w-[calc(100%-44px)] flex-col sm:max-w-[78%]",
          message.isSent ? "items-end" : "items-start"
        )}
      >
        {/* Reply reference */}
        {message.replyTo && (
          <div
            className={cn(
              "mb-1 max-w-full rounded-lg px-3 py-1.5",
              "border-l-2 border-l-primary/50",
              "bg-secondary text-xs text-foreground/80",
              "line-clamp-1 truncate"
            )}
          >
            <span className="font-medium text-primary">
              {message.replyTo.senderName || "Reply"}
            </span>
            <span className="ml-1.5">
              {message.replyTo.isUnsent
                ? "This message was unsent"
                : message.replyTo.content}
            </span>
          </div>
        )}

        {/* Inline Edit Mode */}
        {isEditing && !message.isUnsent ? (
          <div className="w-[min(30rem,70vw)] max-w-full min-w-0">
            <textarea
              ref={editInputRef}
              aria-label="Edit message"
              value={editContent}
              onChange={(e) => {
                setEditContent(e.target.value)
                e.target.style.height = "auto"
                e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia("(pointer: coarse)").matches) { e.preventDefault(); handleSaveEdit() }
                if (e.key === "Escape") handleCancelEdit()
              }}
              disabled={isSaving}
              rows={1}
              className={cn(
                "w-full resize-none rounded-xl px-3 py-2 text-base leading-relaxed",
                "bg-background/80 ring-1 ring-primary/50 focus:outline-none focus:ring-primary",
                "text-foreground placeholder:text-muted-foreground",
                "max-h-[200px] overflow-y-auto",
                isSaving && "opacity-60"
              )}
              style={{ lineHeight: "1.5" }}
            />
            {editError && (
              <p role="alert" className="mt-1 text-xs">{editError}</p>
            )}
            <div className="mt-1.5 flex items-center justify-end gap-2">
              <button
                onClick={handleCancelEdit}
                disabled={isSaving}
                className="min-h-11 rounded-lg px-3 text-xs font-medium text-foreground/75 hover:bg-secondary disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isSaving || !editContent.trim()}
                className="min-h-11 rounded-lg bg-primary px-3 text-xs font-semibold text-background hover:bg-primary/90 disabled:opacity-50"
              >
                {isSaving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        ) : (
        <>
        {/* Message bubble wrapped in Context Menu */}
        <MessageContextMenu
          message={message}
          onReply={onReply}
          onCopy={onCopy}
          onInfo={onInfo}
          onUnsend={onUnsend}
          onDelete={onDelete}
          onEdit={handleStartEdit}
        >
          {message.isUnsent ? (
            <div
              className={cn(
                "w-full break-words text-[14px] leading-relaxed px-4 py-2.5 shadow-sm",
                message.isSent
                  ? "rounded-2xl rounded-br-md bg-primary/20 ring-1 ring-primary/20"
                  : "rounded-2xl rounded-bl-md bg-secondary/50 ring-1 ring-border/30",
              )}
            >
              <span className="flex items-center gap-1.5 text-foreground/70 italic text-[13px]">
                <Undo2 className="h-3 w-3" />
                This message was unsent
              </span>
            </div>
          ) : (
            <div
              className={cn(
                "w-full min-w-0 [overflow-wrap:anywhere] text-[14px] leading-relaxed",
                !isCode && `${styles.messageBubble} border px-3 sm:px-4`,
                !isCode && (message.isSent
                  ? "rounded-xl rounded-br-sm border-primary/25 bg-primary/15 text-foreground"
                  : "rounded-xl rounded-bl-sm bg-message-received text-message-received-foreground"),
                !isCode && prevSame && message.isSent && "rounded-tr-md",
                !isCode && prevSame && !message.isSent && "rounded-tl-md",
                !isCode && nextSame && message.isSent && "rounded-br-md",
                !isCode && nextSame && !message.isSent && "rounded-bl-md"
              )}
            >
              <MessageContent
                content={message.content}
                isSent={message.isSent}
              />
            </div>
          )}
        </MessageContextMenu>

        {(!nextSame || isLast || message.isEdited || message.status === "sending" || message.status === "unknown" || message.status === "failed") && (
          <div
            className={cn(
              "mt-1 flex max-w-full flex-wrap items-center gap-x-1.5 text-[11px] text-foreground/65",
              message.isSent ? "justify-end pr-1" : "pl-1"
            )}
          >
            {message.isEdited && (
              <span title={message.editedAt ? formatLastSeen(message.editedAt).replace("Last seen ", "Edited ") : undefined}>Edited</span>
            )}
            <time dateTime={message.createdAt}>{message.timestamp}</time>
            {message.deliveryIssue && <span role="status">{message.deliveryIssue}</span>}
            {message.isSent && !message.isUnsent && (
              <span className={cn(message.status === "read" ? "text-primary" : "text-foreground/65")}>
                {message.status === "unknown" ? (
                  <CircleHelp role="img" aria-label="Delivery unconfirmed" className="size-3.5"><title>Delivery unconfirmed</title></CircleHelp>
                ) : message.status === "failed" ? (
                  <CircleAlert role="img" aria-label="Send failed" className="size-3.5 text-destructive"><title>Send failed</title></CircleAlert>
                ) : message.status === "read" ? (
                  <CheckCheck role="img" aria-label="Read" className="size-3.5"><title>Read</title></CheckCheck>
                ) : message.status === "sending" ? (
                  <Clock role="img" aria-label="Sending" className="size-3.5"><title>Sending</title></Clock>
                ) : message.status === "sent" ? (
                  <Check role="img" aria-label="Sent" className="size-3.5"><title>Sent</title></Check>
                ) : null}
              </span>
            )}
          </div>
        )}
        </>
        )}
      </div>
    </div>
  )
})


MessageItem.displayName = "MessageItem"
