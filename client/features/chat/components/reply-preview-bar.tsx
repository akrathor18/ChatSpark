"use client"

import { memo } from "react"
import { X, Reply } from "lucide-react"
import { cn } from "@/lib/utils"
import type { Message } from "../containers/ChatContainer"

interface ReplyPreviewBarProps {
  message: Message
  onCancel: () => void
}

export const ReplyPreviewBar = memo(({ message, onCancel }: ReplyPreviewBarProps) => {
  return (
    <div className="mx-auto mb-2 flex max-w-5xl items-center gap-2">
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3",
          "bg-secondary/80 ring-1 ring-border/40",
          "border-l-[3px] border-l-primary"
        )}
      >
        <Reply className="h-4 w-4 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold text-primary leading-none">
            {message.isSent ? "Replying to yourself" : "Replying"}
          </p>
          <p className="mt-0.5 truncate text-[13px] leading-snug text-foreground/75">
            {message.content}
          </p>
        </div>
        <button
          onClick={onCancel}
          type="button"
          aria-label="Cancel reply"
          className={cn(
            "flex size-11 shrink-0 items-center justify-center rounded-lg",
            "text-foreground/75 hover:text-foreground hover:bg-card",
            "transition-all duration-150"
          )}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
})

ReplyPreviewBar.displayName = "ReplyPreviewBar"
