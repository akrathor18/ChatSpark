import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { CornerDownLeft, MessageSquare } from "lucide-react"
import type { ChatUser } from "../containers/ChatContainer"
import { formatLastSeen } from "../utils/formatMessageTime"
import styles from "./chat-workspace.module.css"

export default function NoMessage({ user, onStart, hasDraft }: { user: ChatUser; onStart?: (text: string) => void; hasDraft: boolean }) {
  const firstName = user.name.trim().split(/\s+/)[0] || user.username || "your contact"
  const starters = [
    { label: "Say hello", text: `Hey ${firstName}! 👋` },
    { label: "Share an update", text: "Hey, just wanted to share a quick update." },
    { label: "Let’s collaborate", text: "Hey! I’d love to collaborate on something with you." },
    { label: "Ask a question", text: "Hi! Quick question for you…" },
  ]

  return (
    <div className={styles.welcome}>
      <div className="m-auto w-full max-w-lg">
        <div className="relative mx-auto w-fit">
          <Avatar className="size-20 rounded-2xl border border-primary/30 sm:size-24">
            <AvatarImage src={user.avatar} alt="" />
            <AvatarFallback className="rounded-2xl bg-primary/15 text-2xl font-semibold text-primary">{user.name.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <span className="absolute -bottom-2 -right-2 grid size-8 place-items-center rounded-lg border bg-card text-primary"><MessageSquare size={15} /></span>
        </div>
        <h2 className="mt-6 break-words text-2xl font-semibold tracking-[-.045em] sm:text-4xl">Say hello to {firstName}</h2>
        {user.username && <p className="mt-2 break-all text-sm text-foreground/75">@{user.username}</p>}
        {(user.isOnline || user.lastSeen) && <p className="mt-1 text-xs text-foreground/70">
          {user.isOnline ? <><span className="mr-1 inline-block size-1.5 rounded-full bg-online" />Active now</> : formatLastSeen(user.lastSeen)}
        </p>}
        <p className="mt-4 text-sm text-foreground/70">There are no messages in this conversation yet.</p>
        {onStart && <div aria-label="Conversation starters" className="mx-auto mt-5 flex max-w-sm flex-wrap justify-center gap-2">
          {starters.map(({ label, text }) => <Button key={label} variant="outline" className="min-h-11 bg-card"
            disabled={hasDraft} onClick={() => onStart(text)}><CornerDownLeft className="text-primary" />{label}</Button>)}
        </div>}
      </div>
    </div>
  )
}
