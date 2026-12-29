"use client"
import { captureSession } from "@/lib/session";

import { useState, useEffect, memo } from "react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Clock,
  CheckCheck,
  Check,
  Send,
  User,
  Undo2,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { loadMessageInfo, type MessageInfoResult, type MessageInfoTarget } from "../services/messageInfoRequest"

interface MessageInfoModalProps {
  target: MessageInfoTarget
  ownsOpening: (target: MessageInfoTarget) => boolean
  onOpenChange: (open: boolean) => void
}

export const MessageInfoModal = memo(({ target, ownsOpening, onOpenChange }: MessageInfoModalProps) => {
  const [result, setResult] = useState<MessageInfoResult>({ status: "loading" })
  const info = result.status === "success" ? result.info : null

  useEffect(() => {
    const scope = captureSession();
    const controller = new AbortController();
    setResult({ status: "loading" });
    if (scope) void loadMessageInfo(target, scope, controller.signal, () => ownsOpening(target), setResult);
    return () => controller.abort();
  }, [target, ownsOpening])

  const formatDateTime = (date: string | Date | undefined) => {
    if (!date) return "—"
    return new Date(date).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl bg-card motion-reduce:animate-none sm:max-w-md [&_[data-slot=dialog-close]]:size-11">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-foreground">
            Message Info
          </DialogTitle>
        </DialogHeader>

        {result.status === "loading" ? (
          <div className="flex items-center justify-center py-8">
            <div className="flex items-center gap-2 text-sm text-muted-foreground animate-pulse">
              <Clock className="h-4 w-4 animate-spin" />
              <span>Loading info...</span>
            </div>
          </div>
        ) : info ? (
          <div className="space-y-4">
            {/* Message preview */}
            <div className="rounded-xl bg-secondary/60 p-3.5 ring-1 ring-border/30">
              {info.isUnsent ? (
                <p className="text-sm italic text-muted-foreground">
                  This message was unsent
                </p>
              ) : (
                <p className="line-clamp-4 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
                  {info.content}
                </p>
              )}
            </div>

            {/* Info rows */}
            <div className="space-y-0.5">
              {/* Sender */}
              {info.senderId && typeof info.senderId === "object" && (
                <InfoRow
                  icon={User}
                  label="From"
                  value={info.senderId.name || info.senderId.email || "Unknown"}
                />
              )}

              {/* Sent */}
              <InfoRow
                icon={Send}
                label="Sent"
                value={formatDateTime(info.createdAt)}
                iconClass="text-primary"
              />

              {/* Status */}
              <InfoRow
                icon={info.status === "read" ? CheckCheck : Check}
                label="Status"
                value={
                  info.isUnsent
                    ? "Unsent"
                    : info.status === "read"
                    ? "Read"
                    : info.status === "delivered"
                    ? "Delivered"
                    : "Sent"
                }
                iconClass={
                  info.isUnsent
                    ? "text-muted-foreground"
                    : info.status === "read"
                    ? "text-primary"
                    : "text-muted-foreground"
                }
              />

              {/* Unsent indicator */}
              {info.isUnsent && (
                <InfoRow
                  icon={Undo2}
                  label="Unsent at"
                  value={formatDateTime(info.updatedAt)}
                  iconClass="text-destructive"
                />
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-center py-8">
            <p className="text-sm text-muted-foreground">No info available</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
})

MessageInfoModal.displayName = "MessageInfoModal"

// ── Helper component ────────────────────────────────────────────────────────

function InfoRow({
  icon: Icon,
  label,
  value,
  iconClass,
}: {
  icon: any
  label: string
  value: string
  iconClass?: string
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-accent/30">
      <Icon className={cn("h-4 w-4 shrink-0", iconClass || "text-muted-foreground")} />
      <span className="text-[13px] text-muted-foreground min-w-[60px]">{label}</span>
      <span className="text-[13px] font-medium text-foreground">{value}</span>
    </div>
  )
}
