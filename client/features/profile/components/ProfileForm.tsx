"use client"

import type { FieldErrors, UseFormRegister } from "react-hook-form"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { ProfileFormData } from "../types"

export function ProfileForm({ register, errors, watchedUsername, initialUsername, usernameAvailable,
  usernameMessage, isCheckingUsername, onSubmit, canSave, disabled, feedback }: {
  register: UseFormRegister<ProfileFormData>
  errors: FieldErrors<ProfileFormData>
  watchedUsername: string
  initialUsername: string
  usernameAvailable: boolean | null
  usernameMessage: string | null
  isCheckingUsername: boolean
  onSubmit: React.FormEventHandler<HTMLFormElement>
  canSave: boolean
  disabled: boolean
  feedback?: { text: string; error?: boolean }
}) {
  const usernameChanged = watchedUsername !== initialUsername
  const usernameStatus = errors.username?.message || (usernameChanged && (
    isCheckingUsername ? "Checking availability…" : usernameMessage
  ))
  const input = "h-11 rounded-lg bg-input text-base"
  return (
    <form className="space-y-5" onSubmit={onSubmit}>
      <fieldset disabled={disabled} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="name">Full name</Label>
          <Input id="name" autoComplete="name" className={input}
            aria-invalid={!!errors.name} aria-describedby={errors.name ? "settings-name-error" : undefined}
            {...register("name", { required: "Name is required.", minLength: { value: 2, message: "Use at least 2 characters." } })} />
          {errors.name && <p role="alert" id="settings-name-error" className="text-sm">{errors.name.message}</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="username">Username</Label>
          <Input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} className={input}
            aria-invalid={!!errors.username || (usernameChanged && usernameAvailable === false)}
            aria-describedby="settings-username-help settings-username-status"
            {...register("username", {
              required: "Username is required.",
              validate: value => value === initialUsername ||
                (/^[a-z0-9](?!.*__)[a-z0-9_]{1,18}[a-z0-9]$/.test(value)
                  ? usernameAvailable !== false || usernameMessage || "That username is unavailable."
                  : "Enter a username that matches the rules below."),
            })} />
          <p id="settings-username-help" className="text-xs text-foreground/70">3–20 lowercase letters, numbers or single underscores. Start and end with a letter or number.</p>
          <p id="settings-username-status" role="status" className="empty:hidden text-sm">{usernameStatus}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input id="email" type="email" readOnly aria-describedby="settings-email-help" className={input} {...register("email")} />
          <p id="settings-email-help" className="text-xs text-foreground/70">Your account email can’t be changed here.</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="bio">Bio</Label>
          <textarea id="bio" rows={3} aria-invalid={!!errors.bio} aria-describedby="settings-bio-help"
            className="w-full rounded-lg border bg-input p-3 text-base focus-visible:outline-2 focus-visible:outline-ring"
            {...register("bio", { maxLength: { value: 200, message: "Use 200 characters or fewer." } })} />
          <p id="settings-bio-help" className="text-xs text-foreground/70">{errors.bio?.message || "Up to 200 characters."}</p>
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p role={feedback?.error ? "alert" : "status"} className="text-sm text-foreground/75">{feedback?.text || (canSave ? "Unsaved changes" : "All changes saved")}</p>
        <Button type="submit" className="min-h-11 text-background" disabled={disabled || !canSave}>
          {disabled ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  )
}
