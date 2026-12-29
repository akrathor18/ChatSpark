"use client"

import { memo } from "react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Reply, Copy, Info, Undo2, Trash2, MoreHorizontal, Edit3 } from "lucide-react"
import type { Message } from "../containers/ChatContainer"

export const MessageContextMenu = memo(function MessageContextMenu({ message, children, onReply, onCopy, onInfo, onUnsend, onDelete, onEdit }: {
  message: Message
  children: React.ReactNode
  onReply?: (message: Message) => void
  onCopy?: (content: string) => void
  onInfo?: (messageId: string) => void
  onUnsend?: (messageId: string) => void
  onDelete?: (messageId: string) => void
  onEdit?: (messageId: string) => void
}) {
  if (message.isUnsent || message.id.startsWith("optimistic_")) return <div className="min-w-0 max-w-full">{children}</div>
  const canEdit = message.isSent && Date.now() - new Date(message.createdAt).getTime() < 15 * 60 * 1000

  return (
    <div className="group relative min-w-0 max-w-full">
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Message actions"
          className={`absolute top-0 grid size-11 place-items-center rounded-lg text-foreground/65 hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring ${message.isSent ? "right-full" : "left-full"}`}>
          <MoreHorizontal size={17} />
        </DropdownMenuTrigger>
        <DropdownMenuContent sideOffset={4} align={message.isSent ? "start" : "end"} className="min-w-40">
          {onReply && <DropdownMenuItem className="min-h-11" onClick={() => onReply(message)}><Reply /> Reply</DropdownMenuItem>}
          {onCopy && <DropdownMenuItem className="min-h-11" onClick={() => onCopy(message.content)}><Copy /> Copy</DropdownMenuItem>}
          {onInfo && <DropdownMenuItem className="min-h-11" onClick={() => onInfo(message.id)}><Info /> Info</DropdownMenuItem>}
          {canEdit && onEdit && <DropdownMenuItem className="min-h-11" onClick={() => onEdit(message.id)}><Edit3 /> Edit</DropdownMenuItem>}
          {message.isSent && onUnsend && <DropdownMenuItem className="min-h-11" onClick={() => onUnsend(message.id)}><Undo2 /> Unsend</DropdownMenuItem>}
          {onDelete && <DropdownMenuItem className="min-h-11" onClick={() => onDelete(message.id)}><Trash2 /> Delete</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
})
