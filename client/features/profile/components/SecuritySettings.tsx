"use client"

import { useRef, useState, type FormEvent } from "react"
import { Eye, EyeOff, LogOut, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { captureSession, isCurrentSession } from "@/lib/session"

export function SecuritySettings({ onSignOut, onDeleteAccount, onPasswordSubmit, onDirtyChange, activityError, isLoading }: {
  onSignOut: () => void
  onDeleteAccount: () => void
  onPasswordSubmit: (data: { currentPassword: string; newPassword: string }) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
  activityError: string
  isLoading: boolean
}) {
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [success, setSuccess] = useState(false)

  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const form = event.currentTarget
    const data = new FormData(form)
    const currentPassword = String(data.get("current") ?? "")
    const newPassword = String(data.get("new") ?? "")
    setSuccess(false)
    if (newPassword !== data.get("confirm")) {
      setError("The new passwords don’t match.")
      form.querySelector<HTMLInputElement>("#password-confirm")?.focus()
      return
    }
    const scope = captureSession()
    if (!isCurrentSession(scope)) return
    pending.current = true
    setSaving(true)
    setError("")
    try {
      if (await onPasswordSubmit({ currentPassword, newPassword })) {
        if (!isCurrentSession(scope)) return
        form.reset()
        onDirtyChange(false)
        setSuccess(true)
      } else if (isCurrentSession(scope)) {
        setError("Couldn’t update your password. Check your current password. If you sign in with a provider, manage your password there.")
      }
    } finally {
      if (isCurrentSession(scope)) {
        pending.current = false
        setSaving(false)
      }
    }
  }

  return (
    <div className="max-w-2xl space-y-4">
      <form onSubmit={update} onChange={event => {
        const data = new FormData(event.currentTarget)
        onDirtyChange([...data.values()].some(Boolean))
        setError("")
        setSuccess(false)
      }} className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">Change password</h3>
          <p id="password-hint" className="mt-1 text-sm text-foreground/70">Use at least 8 characters for your new password.</p>
        </div>
        <fieldset disabled={saving || isLoading} className="space-y-4">
          <PasswordField name="current" label="Current password" />
          <PasswordField name="new" label="New password" />
          <PasswordField name="confirm" label="Confirm new password" invalid={error === "The new passwords don’t match."} />
        </fieldset>
        {error && <p id="password-error" role="alert" className="text-sm text-foreground">{error}</p>}
        {success && <p role="status" className="text-sm text-online">Password updated.</p>}
        <Button type="submit" disabled={saving || isLoading} className="min-h-11 text-background">{saving ? "Updating…" : "Update password"}</Button>
      </form>
      <section className="rounded-xl border bg-card p-4 sm:p-6">
        <h3 className="text-lg font-semibold tracking-tight">Session</h3>
        <Button variant="outline" className="mt-3 min-h-11" disabled={isLoading} onClick={onSignOut}><LogOut /> Sign out</Button>
      </section>
      <section className="rounded-xl border border-destructive/60 bg-destructive/5 p-4 sm:p-6">
        <h3 className="text-lg font-semibold tracking-tight">Delete account</h3>
        <p className="mt-1 text-sm text-foreground/75">Permanently delete your ChatSpark account.</p>
        <Button variant="destructive" className="mt-3 min-h-11" disabled={isLoading} onClick={onDeleteAccount}><Trash2 /> Delete account</Button>
      </section>
      {activityError && <p role="alert" className="text-sm">{activityError}</p>}
    </div>
  )
}

function PasswordField({ name, label, invalid }: { name: string; label: string; invalid?: boolean }) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="space-y-2">
      <Label htmlFor={"password-" + name}>{label}</Label>
      <div className="relative">
        <Input id={"password-" + name} name={name} type={visible ? "text" : "password"}
          autoComplete={name === "current" ? "current-password" : "new-password"} required
          minLength={name === "current" ? undefined : 8} aria-invalid={invalid || undefined}
          aria-describedby={invalid ? "password-error" : name !== "current" ? "password-hint" : undefined}
          className="h-11 rounded-lg border-foreground/25 bg-input pr-12 text-base" />
        <Button type="button" variant="ghost" size="icon" aria-label={(visible ? "Hide " : "Show ") + label.toLowerCase()}
          className="absolute inset-y-0 right-0 size-11" onClick={() => setVisible(value => !value)}>
          {visible ? <EyeOff /> : <Eye />}
        </Button>
      </div>
    </div>
  )
}
