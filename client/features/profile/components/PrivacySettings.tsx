"use client"
import { captureSession, isCurrentSession } from "@/lib/session";

import { Shield, Check, ShieldBan, Loader2 } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { SavedPreferences } from "../types"
import { useEffect, useState } from "react"
import * as profileService from "../services/profile.service"

interface PrivacySettingsProps {
  settings: SavedPreferences
  setSettings: (settings: SavedPreferences) => void
  disabled: boolean
}

type BlockedUser = { _id: string; name: string; username?: string; avatar?: string }

export function PrivacySettings({ settings, setSettings, disabled }: PrivacySettingsProps) {
  const [blockedUsers, setBlockedUsers] = useState<BlockedUser[]>([])
  const [isLoadingBlocked, setIsLoadingBlocked] = useState(true)
  const [unblockingId, setUnblockingId] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [actionError, setActionError] = useState("")

  useEffect(() => {
    const controller = new AbortController()
    const fetchBlocked = async () => {
      const scope = captureSession()
      try {
        const res = await profileService.getBlockedUsers(controller.signal)
        if (!isCurrentSession(scope) || controller.signal.aborted) return
        if (Array.isArray(res)) setBlockedUsers(res)
        else setLoadFailed(true)
      } catch {
        if (isCurrentSession(scope) && !controller.signal.aborted) setLoadFailed(true)
      } finally {
        if (isCurrentSession(scope) && !controller.signal.aborted) setIsLoadingBlocked(false)
      }
    }
    void fetchBlocked()
    return () => controller.abort()
  }, [])

  const handleUnblock = async (targetId: string) => {
    const scope = captureSession()
    if (!isCurrentSession(scope)) return
    setUnblockingId(targetId)
    setActionError("")
    try {
      await profileService.unblockUser(targetId)
      if (!isCurrentSession(scope)) return
      setBlockedUsers((prev) => prev.filter((u) => u._id !== targetId))
    } catch {
      if (isCurrentSession(scope)) setActionError("Couldn’t unblock this user. Try again.")
    } finally {
      if (isCurrentSession(scope)) setUnblockingId(null)
    }
  }

  return (
    <div className="space-y-5">
      <label className="flex min-h-14 cursor-pointer items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-secondary">
            <Shield className="h-4 w-4 text-foreground" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">Show online status</p>
            <p className="text-xs text-muted-foreground">Let others see when you&apos;re online</p>
          </div>
        </div>
        <Switch
          aria-label="Show online status"
          disabled={disabled}
          checked={settings.showOnlineStatus}
          onCheckedChange={showOnlineStatus => setSettings({ ...settings, showOnlineStatus })}
          className="data-[state=checked]:bg-primary"
        />
      </label>

      <label className="flex min-h-14 cursor-pointer items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-secondary">
            <Check className="h-4 w-4 text-foreground" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">Read receipts</p>
            <p className="text-xs text-muted-foreground">Show when you&apos;ve read messages</p>
          </div>
        </div>
        <Switch
          aria-label="Read receipts"
          disabled={disabled}
          checked={settings.readReceipts}
          onCheckedChange={readReceipts => setSettings({ ...settings, readReceipts })}
          className="data-[state=checked]:bg-primary"
        />
      </label>

      {/* Blocked Users Section */}
      <div className="border-t border-border pt-5">
        <div className="flex items-center gap-3 mb-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-secondary">
            <ShieldBan className="h-4 w-4 text-foreground" />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">Blocked users</p>
            <p className="text-xs text-muted-foreground">
              Blocked users can&apos;t send you messages
            </p>
          </div>
        </div>

        {isLoadingBlocked ? (
          <div className="flex items-center justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : loadFailed ? (
          <p role="alert" className="text-sm">Couldn’t load blocked users. Reopen Privacy to try again.</p>
        ) : blockedUsers.length === 0 ? (
          <div className="rounded-xl bg-secondary/50 border border-border px-4 py-5 text-center">
            <p className="text-sm text-muted-foreground">No blocked users</p>
            <p className="text-xs text-muted-foreground/70 mt-1">
              Users you block will appear here
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            {blockedUsers.map((user) => (
              <div
                key={user._id}
                className="flex items-center justify-between gap-3 rounded-xl px-3 py-2.5 hover:bg-secondary/50 transition-colors duration-200"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar className="h-9 w-9 ring-2 ring-border shrink-0">
                    <AvatarImage src={user.avatar} alt={user.name} />
                    <AvatarFallback className="bg-secondary text-xs font-medium text-foreground">
                      {user.name?.slice(0, 2)?.toUpperCase() || "??"}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">
                      {user.name}
                    </p>
                    {user.username && (
                      <p className="truncate text-xs text-muted-foreground">
                        @{user.username}
                      </p>
                    )}
                  </div>
                </div>
                <Button
                  onClick={() => handleUnblock(user._id)}
                  disabled={!!unblockingId}
                  variant="ghost"
                  size="sm"
                  className="min-h-11 px-3 text-xs font-medium text-primary hover:bg-primary/10 hover:text-primary shrink-0"
                >
                  {unblockingId === user._id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    "Unblock"
                  )}
                </Button>
              </div>
            ))}
          </div>
        )}
        {actionError && <p role="alert" className="mt-3 text-sm">{actionError}</p>}
      </div>
    </div>
  )
}
