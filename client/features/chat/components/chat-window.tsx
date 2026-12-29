"use client"
import { captureSession, isCurrentSession, sessionTimeout } from "@/lib/session";

import { useMemo, memo, useState, useRef, useEffect } from "react"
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
  Phone,
  Video,
  MoreHorizontal,
  Paperclip,
  Smile,
  Send,
  ImageIcon,
  Check,
  CheckCheck,
  CircleAlert,
  CircleHelp,
  Download,
  Sparkles,
  ArrowLeft,
  Clock,
  AlertCircle,
  Trash2,
  ShieldBan,
  ShieldCheck,
  Undo2,
  Reply,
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

import ChatSkeleton from "./chat-skeleton"
import ChatWindowSkeleton from "./chatWindow-skeleton"

const EmojiPicker = dynamic(() => import("emoji-picker-react"), { ssr: false })

interface ChatWindowLayoutProps {
  user: ChatUser | null
  messages: Message[]
  inputValue: string
  setInputValue: (value: string) => void
  virtuosoRef: React.RefObject<VirtuosoHandle | null>
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  onSend: () => void
  deliveryReady: boolean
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

  const isOtherTyping = useMemo(() => {
    if (!selectedConversationId) return false
    const typers = typingUsers[selectedConversationId] || {}
    return Object.keys(typers).length > 0
  }, [typingUsers, selectedConversationId])

  if (isLoading && messages.length === 0) {
    return <ChatWindowSkeleton />
  }

  if (!user) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-background/50">
        <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-primary/10 ring-1 ring-primary/20">
          <Sparkles className="h-9 w-9 text-primary" />
        </div>
        <h2 className="mt-6 text-xl font-semibold text-foreground">
          Welcome to ChatSpark
        </h2>
        <p className="mt-2 max-w-xs text-center text-sm leading-relaxed text-muted-foreground">
          Select a conversation to start messaging with your team.
        </p>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-background overflow-hidden relative">
      {/* Header */}
      <header className="flex shrink-0 items-center justify-between border-b border-border bg-card/50 px-4 py-3 z-10">
        <div className="flex items-center gap-3">
          {onBack && (
            <Button
              variant="ghost"
              size="icon"
              onClick={onBack}
              className="mr-1 h-9 w-9 rounded-lg text-muted-foreground transition-colors duration-200 hover:bg-secondary hover:text-foreground md:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </Button>
          )}
          <div className="relative">
            <Avatar className="h-10 w-10 ring-2 ring-border">
              <AvatarImage src={user.avatar} alt={user.name} />
              <AvatarFallback className="bg-secondary text-sm font-medium text-foreground">
                {user.name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            {user.isOnline && (
              <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card bg-online" />
            )}
          </div>
          <div>
            <h2 className="text-sm font-semibold text-foreground truncate max-w-[120px] sm:max-w-none">
              {user.name}
            </h2>
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              {user.isOnline ? "Active now" : formatLastSeen(user.lastSeen)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {/* <Button variant="ghost" size="icon" className="h-9 w-9 rounded-lg text-muted-foreground"><Phone className="h-4 w-4" /></Button>
          <Button variant="ghost" size="icon" className="h-9 w-9 rounded-lg text-muted-foreground"><Video className="h-4 w-4" /></Button> */}
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Conversation options" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "h-9 w-9 rounded-lg text-muted-foreground")}>
              <MoreHorizontal className="h-4 w-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {offlineSnapshotAction && (
                <DropdownMenuItem onClick={offlineSnapshotAction.run} disabled={offlineSnapshotAction.disabled}>
                  <Download className="mr-2 size-4" />
                  {offlineSnapshotAction.label}
                </DropdownMenuItem>
              )}
              {isBlockedByMe ? (
                <DropdownMenuItem
                  onClick={onUnblockUser}
                  className="cursor-pointer"
                >
                  <ShieldCheck className="mr-2 h-4 w-4" />
                  Unblock User
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  onClick={onBlockUser}
                  className="text-destructive focus:text-destructive focus:bg-destructive/10 cursor-pointer"
                >
                  <ShieldBan className="mr-2 h-4 w-4" />
                  Block User
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={onDeleteChat}
                className="text-destructive focus:text-destructive focus:bg-destructive/10 cursor-pointer"
              >
                <Trash2 className="mr-2 h-4 w-4" />
                Delete Chat
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {/* Messages */}
      <div className="flex-1 min-h-0 bg-background/50 relative">
        {messages.length === 0 ? (
          historyError ? (
            <div className="grid h-full place-content-center gap-2 text-center text-sm text-muted-foreground">
              <p role="status">{historyError}</p>
              <button type="button" className="underline" onClick={onRetryHistory}>Retry loading history</button>
            </div>
          ) : <NoMessage user={user} onSendMessage={setInputValue} />
        ) : (
          <Virtuoso
            key={selectedConversationId}
            ref={virtuosoRef}
            scrollerRef={scrollerRef}
            style={{ height: "100%" }}
            data={messages}
            computeItemKey={(_index, message) => message.renderKey ?? message.id}
            increaseViewportBy={{ top: 300, bottom: 300 }}
            initialTopMostItemIndex={Math.max(0, messages.length - 1)}
            followOutput="smooth"
            atBottomStateChange={onAtBottomChange}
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
                    prevSame={!showDateSeparator && prev?.isSent === message.isSent}
                    nextSame={next?.isSent === message.isSent && !isDifferentDay(message.createdAt, next?.createdAt)}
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
                    <div className="flex items-center gap-2 text-[10px] text-muted-foreground animate-pulse">
                      <Clock className="h-3 w-3 animate-spin" />
                      <span>Loading history...</span>
                    </div>
                  )}
                  {olderHistoryError && !isLoadingOlder && (
                    <button type="button" className="px-2 text-xs text-muted-foreground underline"
                      title={olderHistoryError} onClick={onLoadOlder}>
                      Retry loading older messages
                    </button>
                  )}
                </div>
              ),
              Footer: () => (
                <div className="pb-4">
                  {isOtherTyping && (
                    <div className="mt-1 px-4 flex justify-start">
                      <div className="flex flex-col items-start">
                        <div className="rounded-2xl rounded-bl-md bg-secondary px-4 py-3 shadow-sm ring-1 ring-border/40">
                          <div className="flex items-center gap-1.5 font-medium text-xs text-muted-foreground">
                            Typing...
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
        <div className="shrink-0 border-t border-border bg-card/30 p-3 pb-safe z-10">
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
              className="h-8 px-3 text-xs font-medium text-primary hover:bg-primary/10 hover:text-primary transition-all duration-200"
            >
              Unblock
            </Button>
          </div>
        </div>
      ) : isBlockedMe ? (
        <div className="shrink-0 border-t border-border bg-card/30 p-3 pb-safe z-10">
          <div className="flex items-center gap-2.5 rounded-2xl bg-secondary/80 border border-border px-4 py-3">
            <ShieldBan className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="text-sm text-muted-foreground">
              You can&apos;t send messages to this user
            </span>
          </div>
        </div>
      ) : (
        <div className="shrink-0 border-t border-border bg-card/30 p-3 pb-safe z-10">
          {sendIssue && <p role="alert" className="mb-2 text-xs text-destructive">{sendIssue}</p>}
          {/* Reply preview bar */}
          {replyingTo && (
            <ReplyPreviewBar
              message={replyingTo}
              onCancel={() => onCancelReply?.()}
            />
          )}
          <div className="flex items-end gap-2 rounded-2xl bg-input px-3 py-2 ring-1 ring-border/50 focus-within:ring-primary/40 transition-all duration-200">
            <div className="flex shrink-0 items-center gap-0.5 pb-0.5">
              <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground"><Paperclip className="h-4 w-4" /></Button>
              <Button variant="ghost" size="icon" className="hidden h-8 w-8 rounded-lg text-muted-foreground sm:flex"><ImageIcon className="h-4 w-4" /></Button>
            </div>
            <textarea
              ref={inputRef}
              value={inputValue}
              onChange={onInputChange}
              onKeyDown={onKeyDown}
              placeholder="Type a message..."
              rows={1}
              className="max-h-32 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-sm text-foreground focus:outline-none"
              style={{ lineHeight: "1.5" }}
            />
            <div className="flex shrink-0 items-center gap-0.5 pb-0.5">
              <DropdownMenu>
                <DropdownMenuTrigger className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "hidden h-8 w-8 rounded-lg text-muted-foreground sm:flex")}>
                  <Smile className="h-4 w-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end" className="p-0 border-none bg-transparent shadow-none w-auto">
                  <div onKeyDown={(e) => e.stopPropagation()}>
                    <EmojiPicker
                      onEmojiClick={(emojiData) => {
                        setInputValue(inputValue + emojiData.emoji)
                      }}
                      theme={resolvedTheme === "light" ? Theme.LIGHT : Theme.DARK}
                      autoFocusSearch={true}
                    />
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                onClick={onSend}
                disabled={!inputValue.trim() || !deliveryReady}
                title={deliveryReady ? "Send message" : deliveryNotice}
                size="icon"
                className="h-8 w-8 rounded-lg bg-primary text-primary-foreground shadow-sm shadow-primary/30 hover:bg-primary/90 hover:shadow-md transition-all duration-200 disabled:opacity-40"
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
        "flex px-4 py-0",
        message.isSent ? "justify-end" : "justify-start",
        prevSame ? "pt-0.5" : "pt-3"
      )}
    >
      <div
        className={cn(
          "flex min-w-0 max-w-[85%] flex-col sm:max-w-[70%]",
          message.isSent ? "items-end" : "items-start"
        )}
      >
        {/* Reply reference */}
        {message.replyTo && (
          <div
            className={cn(
              "mb-1 max-w-full rounded-lg px-3 py-1.5",
              "border-l-2 border-l-primary/50",
              "bg-accent/40 text-[12px] text-muted-foreground",
              "line-clamp-1 truncate"
            )}
          >
            <span className="font-medium text-primary/70">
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
          <div className="w-full min-w-[220px]">
            <textarea
              ref={editInputRef}
              value={editContent}
              onChange={(e) => {
                setEditContent(e.target.value)
                e.target.style.height = "auto"
                e.target.style.height = `${Math.min(e.target.scrollHeight, 200)}px`
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSaveEdit() }
                if (e.key === "Escape") handleCancelEdit()
              }}
              disabled={isSaving}
              rows={1}
              className={cn(
                "w-full resize-none rounded-xl px-3 py-2 text-[14px] leading-relaxed",
                "bg-background/80 ring-1 ring-primary/50 focus:outline-none focus:ring-primary",
                "text-foreground placeholder:text-muted-foreground",
                "max-h-[200px] overflow-y-auto",
                isSaving && "opacity-60"
              )}
              style={{ lineHeight: "1.5" }}
            />
            {editError && (
              <p className="mt-1 text-[11px] text-destructive">{editError}</p>
            )}
            <div className="mt-1.5 flex items-center justify-end gap-2">
              <button
                onClick={handleCancelEdit}
                disabled={isSaving}
                className="rounded-lg px-3 py-1 text-[12px] font-medium text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveEdit}
                disabled={isSaving || !editContent.trim()}
                className="rounded-lg bg-primary px-3 py-1 text-[12px] font-semibold text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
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
              <span className="flex items-center gap-1.5 text-muted-foreground italic text-[13px]">
                <Undo2 className="h-3 w-3" />
                This message was unsent
              </span>
            </div>
          ) : (
            <div
              className={cn(
                "w-full break-words text-[14px] leading-relaxed transition-all duration-200",
                !isCode && "px-4 py-2.5 shadow-sm",
                !isCode && (message.isSent
                  ? "rounded-2xl rounded-br-md bg-primary text-primary-foreground font-medium"
                  : "rounded-2xl rounded-bl-md bg-secondary text-foreground ring-1 ring-border/40"),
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

        {(!nextSame || isLast || message.status === "unknown" || message.status === "failed") && (
          <div
            className={cn(
              "mt-1 flex items-center gap-1 text-[10px] text-muted-foreground",
              message.isSent ? "justify-end pr-1" : "pl-1"
            )}
          >
            {message.isEdited && (
              <span className="italic opacity-70">Edited</span>
            )}
            <span>{message.timestamp}</span>
            {message.deliveryIssue && <span role="status">{message.deliveryIssue}</span>}
            {message.isSent && !message.isUnsent && (
              <span className={cn(message.status === "read" ? "text-primary" : "text-muted-foreground")}>
                {message.status === "unknown" ? (
                  <CircleHelp role="img" aria-label="Delivery unknown" className="size-3"><title>Delivery unknown</title></CircleHelp>
                ) : message.status === "failed" ? (
                  <CircleAlert role="img" aria-label="Send failed" className="size-3 text-destructive"><title>Send failed</title></CircleAlert>
                ) : message.status === "read" ? (
                  <CheckCheck className="h-3 w-3" />
                ) : message.status === "sending" ? (
                  <Clock className="h-3 w-3 animate-pulse" />
                ) : (
                  <Check className="h-3 w-3" />
                )}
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
