"use client"

import { useRef, useState } from "react"
import { Camera, Trash2 } from "lucide-react"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { captureSession, isCurrentSession } from "@/lib/session"
import { cn } from "@/lib/utils"

const accepted = "image/jpeg,image/png,image/webp,image/gif"

export function AvatarUpload({ avatar, name, username, disabled, upload, remove }: {
  avatar?: string
  name: string
  username: string
  disabled: boolean
  upload: (file: File) => Promise<boolean>
  remove: () => Promise<boolean>
}) {
  const input = useRef<HTMLInputElement>(null)
  const [working, setWorking] = useState<"upload" | "remove" | null>(null)
  const pending = useRef(false)
  const [error, setError] = useState("")
  const [dragging, setDragging] = useState(false)

  async function change(file?: File) {
    if (disabled || pending.current) return
    setError("")
    if (file && !accepted.split(",").includes(file.type)) return setError("Choose a JPG, PNG, WebP, or GIF image.")
    if (file && file.size > 5 * 1024 * 1024) return setError("Choose an image under 5 MB.")
    const scope = captureSession()
    if (!isCurrentSession(scope)) return
    pending.current = true
    setWorking(file ? "upload" : "remove")
    try {
      if (!await (file ? upload(file) : remove()) && isCurrentSession(scope)) {
        setError(file ? "Couldn’t upload your photo. Try again." : "Couldn’t remove your photo. Try again.")
      }
    } finally {
      if (isCurrentSession(scope)) {
        pending.current = false
        setWorking(null)
      }
    }
  }

  return (
    <aside aria-label="Profile identity" aria-busy={!!working}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return
        event.preventDefault()
        if (!disabled && !working) setDragging(true)
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={event => {
        event.preventDefault()
        setDragging(false)
        const file = event.dataTransfer.files[0]
        if (file) void change(file)
      }}
      className={cn("relative min-w-0 overflow-hidden rounded-xl border bg-card p-4 sm:p-5", dragging && "border-primary")}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 hidden h-20 border-b bg-primary/10 lg:block" />
      <div className="relative lg:pt-4">
        <div className="flex items-center gap-3 lg:block">
          <Avatar className="size-14 shrink-0 rounded-2xl border border-primary/30 lg:size-[78px] lg:border-4 lg:border-card lg:ring-1 lg:ring-primary/30">
            <AvatarImage src={avatar} alt="" />
            <AvatarFallback className="rounded-xl bg-primary/10 text-lg font-semibold text-primary lg:text-xl">{name.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 lg:mt-3">
            <h3 className="break-words text-xl font-semibold tracking-tight">{name}</h3>
            <p className="break-all text-sm text-foreground/70">@{username}</p>
          </div>
        </div>
        <input hidden ref={input} type="file" accept={accepted} onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ""
          if (file) void change(file)
        }} />
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-11" disabled={disabled || !!working} onClick={() => input.current?.click()}>
            <Camera /> {working === "upload" ? "Uploading…" : avatar ? "Change photo" : "Upload photo"}
          </Button>
          {avatar && <Button variant="ghost" className="min-h-11" disabled={disabled || !!working} onClick={() => void change()}>
            <Trash2 /> {working === "remove" ? "Removing…" : "Remove"}
          </Button>}
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-foreground">{error}</p>}
        <p className="mt-2 text-xs text-foreground/65">JPG, PNG, WebP or GIF · 5 MB max</p>
      </div>
    </aside>
  )
}
