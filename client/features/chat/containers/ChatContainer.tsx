"use client"
import { captureSession, isCurrentSession, sessionTimeout } from "@/lib/session";

import { memo, useState, useRef, useEffect, useLayoutEffect, useCallback } from "react"
import { useShallow } from "zustand/react/shallow"
import { ChatWindow as ChatWindowLayout } from "../components/chat-window"
import { MessageInfoModal } from "../components/message-info-modal"
import type { MessageInfoTarget } from "../services/messageInfoRequest"
import { useConversationStore } from "../store/useConversationStore"
import { INITIAL_HISTORY_INDEX, useMessageStore } from "../store/useMessageStore"
import * as messageService from "../services/message.service"
import { invalidateOfflineSnapshot } from "../services/offlineSnapshot"
import { emitSocket, getSocket, retryChatRecovery } from "@/lib/socket"
import { VirtuosoHandle } from "react-virtuoso"
import { requestNotificationPermission } from "@/lib/notification"

export interface Message {
    renderKey?: string
    id: string
    content: string
    timestamp: string
    createdAt: string
    isSent: boolean
    status?: "sending" | "sent" | "read" | "failed" | "unknown"
    deliveryIssue?: string
    isUnsent?: boolean
    isEdited?: boolean
    editedAt?: string
    replyTo?: {
        id: string
        content: string
        senderName?: string
        isUnsent?: boolean
    }
    senderId?: string
}

export interface ChatUser {
    id: string
    name: string
    username?: string
    email: string
    avatar: string
    isOnline: boolean
    lastSeen?: string
}

interface ChatContainerProps {
    user: ChatUser | null
    messages: Message[]
    onSendMessage: (content: string, replyToId?: string) => Promise<boolean>
    deliveryReady: boolean
    deliveryNotice: string
    historyReady: boolean
    onTyping?: () => void
    onBack?: () => void
    onDeleteChat?: () => void
    offlineSnapshotAction?: { label: string; run: () => void; disabled?: boolean }
    isBlockedByMe?: boolean
    isBlockedMe?: boolean
    onBlockUser?: () => void
    onUnblockUser?: () => void
    newMessageTrigger?: number
}

const EMPTY_TYPERS = {};

export const ChatContainer = memo(function ChatContainer({
    user,
    messages,
    onSendMessage,
    deliveryReady,
    deliveryNotice,
    historyReady,
    onTyping,
    onBack,
    onDeleteChat,
    offlineSnapshotAction,
    isBlockedByMe,
    isBlockedMe,
    onBlockUser,
    onUnblockUser,
    newMessageTrigger = 0,
}: ChatContainerProps) {
    // ── State ──────────────────────────────────────────────────────────────────
    const [drafts, setDrafts] = useState<Record<string, string>>({})
    const [infoTarget, setInfoTarget] = useState<(MessageInfoTarget & { opening: number }) | null>(null)
    const infoOwner = useRef<typeof infoTarget>(null)
    const nextOpening = useRef(0)
    const { selectedConversationId, replyingTo, setReplyingTo, isOtherTyping } = useConversationStore(useShallow(state => ({
        selectedConversationId: state.selectedConversationId,
        replyingTo: state.replyingTo,
        setReplyingTo: state.setReplyingTo,
        isOtherTyping: state.selectedConversationId !== null &&
            Object.keys(state.typingUsers[state.selectedConversationId] ?? EMPTY_TYPERS).length > 0,
    })));
    const { fetchOlderMessages, pagination, isLoading, error, removeMessage, updateMessage } = useMessageStore(useShallow(state => ({
        fetchOlderMessages: state.fetchOlderMessages,
        pagination: selectedConversationId ? state.history[selectedConversationId] : undefined,
        isLoading: state.isLoading,
        error: state.error,
        removeMessage: state.removeMessage,
        updateMessage: state.updateMessage,
    })));
    const inputValue = selectedConversationId ? drafts[selectedConversationId] ?? "" : ""
    const setInputValue = (value: string) => {
        const id = selectedConversationId
        if (id) setDrafts(current => ({ ...current, [id]: value }))
    }
    const ownsInfo = useCallback((target: MessageInfoTarget) => {
        return infoOwner.current === target && useConversationStore.getState().selectedConversationId === target.conversationId &&
            Boolean(useMessageStore.getState().messages[target.conversationId]?.some(row => row._id === target.messageId && !row.isUnsent));
    }, []);
    const closeInfo = useCallback((target: MessageInfoTarget) => {
        if (infoOwner.current !== target) return;
        infoOwner.current = null;
        setInfoTarget(null);
    }, []);
    useLayoutEffect(() => {
        const invalidate = () => {
            const target = infoOwner.current;
            if (target && !ownsInfo(target)) closeInfo(target);
        };
        const selection = useConversationStore.subscribe(invalidate);
        const history = useMessageStore.subscribe(invalidate);
        return () => { selection(); history(); };
    }, [ownsInfo, closeInfo]);
    const replyMessage = replyingTo?.conversationId === selectedConversationId
        ? messages.find(message => message.id === replyingTo?.messageId && !message.isUnsent)
        : undefined;

    // ── Refs ───────────────────────────────────────────────────────────────────
    const virtuosoRef = useRef<VirtuosoHandle>(null)
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const followingTail = useRef(true)
    const trackTail = useCallback((atBottom: boolean) => { followingTail.current = atBottom }, [])

    // ── Scroll helper ──────────────────────────────────────────────────────────
    // Uses absolute scrollTo instead of scrollToIndex("LAST"). scrollToIndex("LAST")
    // aligns the last item to the viewport, which ignores the Footer padding and
    // causes the last message to look cut off or touch the input bar directly.
    const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth", onlyFollowing = false) => {
        // We use a small timeout instead of requestAnimationFrame because Virtuoso
        // needs a moment to render the new item and update its internal scrollHeight.
        sessionTimeout(captureSession(), () => {
            if (onlyFollowing && !followingTail.current) return
            // Number.MAX_SAFE_INTEGER ensures we hit the absolute bottom of the scroll container
            const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
            virtuosoRef.current?.scrollTo({ top: 9999999, behavior: reduced ? "auto" : behavior })
        }, 100)
    }, [])

    // Scroll to bottom whenever the typing indicator appears so it is always
    // visible. Virtuoso's followOutput only fires on data-array changes, not
    // on Footer height changes, so we must drive this imperatively.
    useEffect(() => {
        if (isOtherTyping && followingTail.current) {
            scrollToBottom("smooth", true)
        }
    }, [isOtherTyping, scrollToBottom])

    // Scroll when a new socket message arrives (triggered from page.tsx)
    useEffect(() => {
        if (newMessageTrigger > 0 && followingTail.current) {
            scrollToBottom("smooth", true)
        }
    }, [newMessageTrigger, scrollToBottom])

    // ── Notification request ───────────────────────────────────────────────────────────────
    useEffect(() => {
    requestNotificationPermission();
}, []);
    // ── Handlers ───────────────────────────────────────────────────────────────

    const handleLoadOlder = useCallback(() => {
        if (selectedConversationId) {
            fetchOlderMessages(selectedConversationId);
        }
    }, [selectedConversationId, fetchOlderMessages]);

    const submitting = useRef(false);
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [sendIssueFor, setSendIssueFor] = useState<string | null>(null)
    const handleSend = useCallback(async () => {
        if (!inputValue.trim() || !selectedConversationId || !deliveryReady) return
        if (submitting.current || (replyingTo && !replyMessage)) return
        const scope = captureSession()
        if (!isCurrentSession(scope)) return
        submitting.current = true
        setIsSubmitting(true)
        setSendIssueFor(null)
        let accepted = false
        try {
            accepted = await onSendMessage(inputValue.trim(), replyMessage?.id)
        } catch {
            if (process.env.NODE_ENV === "development") console.warn("Message dispatch failed")
        } finally {
            if (isCurrentSession(scope)) {
                submitting.current = false
                setIsSubmitting(false)
            }
        }
        if (!isCurrentSession(scope)) return
        if (accepted) setDrafts(values => values[selectedConversationId] === inputValue ? { ...values, [selectedConversationId]: "" } : values)
        if (useConversationStore.getState().selectedConversationId !== selectedConversationId) return
        if (!accepted) {
            setSendIssueFor(selectedConversationId)
            return
        }

        // Clear reply state after sending
        if (replyingTo && useConversationStore.getState().replyingTo === replyingTo) setReplyingTo(null)

        // Scroll to the newly-added optimistic message.
        // requestAnimationFrame waits for the React paint so Virtuoso has
        // already rendered the new item before we ask it to scroll.
        scrollToBottom()

        if (inputRef.current) {
            inputRef.current.focus()
        }
    }, [inputValue, replyingTo, replyMessage, onSendMessage, selectedConversationId, setReplyingTo, scrollToBottom, deliveryReady])

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing &&
            !window.matchMedia("(pointer: coarse)").matches) {
            e.preventDefault()
            handleSend()
        }
    }

    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        setInputValue(e.target.value)
        
        // Trigger typing indicator
        if (onTyping) onTyping()
    }

    // ── Context Menu Handlers ──────────────────────────────────────────────────

    const handleReply = useCallback((message: Message) => {
        if (!selectedConversationId || message.isUnsent) return
        const canonical = useMessageStore.getState().messages[selectedConversationId]?.find(row => row._id === message.id)
        if (!canonical || canonical.isUnsent) return
        setReplyingTo({ conversationId: selectedConversationId, messageId: message.id })
        // Focus input when replying
        sessionTimeout(captureSession(), () => {
            inputRef.current?.focus()
        }, 100)
    }, [selectedConversationId, setReplyingTo])

    const handleCancelReply = useCallback(() => {
        setReplyingTo(null)
    }, [setReplyingTo])

    const handleCopyMessage = useCallback(async (content: string) => {
        const scope = captureSession()
        try {
            if (!isCurrentSession(scope)) return
            await navigator.clipboard.writeText(content)
        } catch {
            if (!isCurrentSession(scope)) return
            // Fallback for older browsers
            const textarea = document.createElement("textarea")
            textarea.value = content
            textarea.style.position = "fixed"
            textarea.style.opacity = "0"
            document.body.appendChild(textarea)
            textarea.select()
            document.execCommand("copy")
            document.body.removeChild(textarea)
        }
    }, [])

    const handleUnsendMessage = useCallback((messageId: string) => {
        if (!selectedConversationId) return
        const scope = captureSession()
        if (isCurrentSession(scope)) invalidateOfflineSnapshot()
        emitSocket(getSocket(scope), scope, "unsend_message", {
            conversationId: selectedConversationId,
            messageId,
        })
    }, [selectedConversationId])

    const handleDeleteMessage = useCallback(async (messageId: string) => {
        const scope = captureSession()
        if (!isCurrentSession(scope)) return
        if (!selectedConversationId) return
        invalidateOfflineSnapshot()

        try {
            // Optimistic update — remove from local state immediately
            removeMessage(selectedConversationId, messageId)
            
            // Persist to backend
            await messageService.deleteMessageForMe(messageId)
            if (isCurrentSession(scope)) {
                useMessageStore.getState().confirmRemoval(selectedConversationId, messageId)
            }
        } catch (err) {
            if (isCurrentSession(scope)) console.error("Failed to delete message:", err)
        } finally {
            if (isCurrentSession(scope)) invalidateOfflineSnapshot()
        }
    }, [selectedConversationId, removeMessage])

    const handleEditMessage = useCallback(async (messageId: string, newContent: string) => {
        if (!selectedConversationId) return

        // Skip API call if content hasn't changed
        const existingMsg = useMessageStore.getState().messages[selectedConversationId]?.find(
            (m: any) => (m._id?.toString() || m.id?.toString()) === messageId
        )
        if (existingMsg && existingMsg.content === newContent) return

        const scope = captureSession()
        if (!isCurrentSession(scope)) return
        invalidateOfflineSnapshot()
        const res: any = await messageService.editMessage(messageId, newContent)
        if (!isCurrentSession(scope)) return
        const updated = res?.data?.message ?? res?.message
        if (!updated) return

        updateMessage(selectedConversationId, messageId, {
            content: updated.content,
            isEdited: true,
            editedAt: updated.editedAt,
        })
    }, [selectedConversationId, updateMessage])

    const handleMessageInfo = useCallback((messageId: string) => {
        if (!selectedConversationId || !isCurrentSession(captureSession()) ||
            !useMessageStore.getState().messages[selectedConversationId]?.some(row => row._id === messageId && !row.isUnsent)) return;
        const target = { conversationId: selectedConversationId, messageId, opening: ++nextOpening.current };
        infoOwner.current = target;
        setInfoTarget(target);
    }, [selectedConversationId])

    return (
        <>
            <ChatWindowLayout
                user={user}
                selectedConversationId={selectedConversationId}
                isOtherTyping={isOtherTyping}
                messages={messages}
                inputValue={inputValue}
                setInputValue={setInputValue}
                virtuosoRef={virtuosoRef}
                inputRef={inputRef}
                onSend={handleSend}
                deliveryReady={deliveryReady}
                isSubmitting={isSubmitting}
                historyReady={historyReady && pagination?.stale === false}
                emptyConfirmed={pagination?.emptyConfirmed === true}
                deliveryNotice={deliveryNotice}
                sendIssue={sendIssueFor !== null && sendIssueFor === selectedConversationId
                    ? "Couldn’t send. Your draft is still here. Check the connection and try again." : undefined}
                onInputChange={handleInputChange}
                onKeyDown={handleKeyDown}
                onBack={onBack}
                onDeleteChat={onDeleteChat}
                offlineSnapshotAction={offlineSnapshotAction}
                onLoadOlder={handleLoadOlder}
                isLoadingOlder={pagination?.loading === "older"}
                hasMore={pagination?.hasMore ?? false}
                olderHistoryError={pagination?.olderError}
                historyError={error}
                onRetryHistory={retryChatRecovery}
                firstItemIndex={pagination?.firstItemIndex ?? INITIAL_HISTORY_INDEX}
                onAtBottomChange={trackTail}
                isLoading={isLoading}
                isBlockedByMe={isBlockedByMe}
                isBlockedMe={isBlockedMe}
                onBlockUser={onBlockUser}
                onUnblockUser={onUnblockUser}
                replyingTo={replyMessage}
                onReply={handleReply}
                onCancelReply={handleCancelReply}
                onCopyMessage={handleCopyMessage}
                onUnsendMessage={handleUnsendMessage}
                onDeleteMessage={handleDeleteMessage}
                onMessageInfo={handleMessageInfo}
                onEditMessage={handleEditMessage}
            />
            {infoTarget && infoTarget.conversationId === selectedConversationId &&
                messages.some(message => message.id === infoTarget.messageId && !message.isUnsent) && (
                <MessageInfoModal key={infoTarget.opening} target={infoTarget} ownsOpening={ownsInfo}
                    onOpenChange={open => { if (!open) closeInfo(infoTarget); }} />
            )}
        </>
    )
})
