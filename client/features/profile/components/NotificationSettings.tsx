"use client"

import { Bell } from "lucide-react"
import { Switch } from "@/components/ui/switch"
import { SavedPreferences } from "../types"

export function NotificationSettings({ settings, setSettings, disabled }: {
  settings: SavedPreferences
  setSettings: (settings: SavedPreferences) => void
  disabled: boolean
}) {
  return (
    <label className="flex min-h-14 cursor-pointer items-center gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-secondary text-primary"><Bell size={17} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">Browser message alerts</span>
        <span className="mt-0.5 block text-sm text-foreground/70">Show alerts when this tab is in the background and browser permission is granted.</span>
      </span>
      <Switch aria-label="Browser message alerts" disabled={disabled} checked={settings.notifications}
        onCheckedChange={notifications => setSettings({ ...settings, notifications })} />
    </label>
  )
}
