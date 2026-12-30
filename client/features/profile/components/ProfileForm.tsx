"use client"

import { useWatch, type Control, type FieldErrors, type UseFormRegister } from "react-hook-form"
import { Lock } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { cn } from "@/lib/utils"
import type { ProfileFormData } from "../types"

export function ProfileForm({ register, control, errors, watchedUsername, initialUsername, usernameAvailable,
  usernameMessage, isCheckingUsername, onSubmit, canSave, disabled, feedback }: {
  register: UseFormRegister<ProfileFormData>
  control: Control<ProfileFormData>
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
  const bio = useWatch({ control, name: "bio" })
  const bioLimit = 200
  const pending = canSave || disabled
  const input = "h-11 scroll-mb-20 rounded-lg border-foreground/25 bg-input text-base"
  return (
    <form className={cn("space-y-5", pending && "max-md:pb-[max(4.5rem,calc(env(safe-area-inset-bottom)+3.5rem))]")} onSubmit={onSubmit}>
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
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="email">Email</Label>
            <span className="inline-flex items-center gap-1 rounded-md border bg-secondary px-1.5 py-0.5 text-xs text-foreground/75"><Lock size={12} aria-hidden="true" /> Read only</span>
          </div>
          <Input id="email" type="email" readOnly aria-describedby="settings-email-help"
            className="h-11 rounded-lg border-dashed border-foreground/25 bg-secondary text-base text-foreground/75" {...register("email")} />
          <p id="settings-email-help" className="text-xs text-foreground/70">Your account email can’t be changed here.</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="bio">Bio</Label>
          <textarea id="bio" rows={3} aria-invalid={!!errors.bio} aria-describedby="settings-bio-help"
            className="w-full scroll-mb-20 rounded-lg border border-foreground/25 bg-input p-3 text-base focus-visible:outline-2 focus-visible:outline-ring aria-invalid:border-destructive"
            {...register("bio", { maxLength: { value: bioLimit, message: "Use 200 characters or fewer." } })} />
          <div id="settings-bio-help" className="flex items-baseline justify-between gap-2 text-xs text-foreground/75">
            <span>{errors.bio?.message || "Up to 200 characters."}</span>
            <span className="shrink-0 tabular-nums" aria-label={`${bio.length} of ${bioLimit} characters`}>{bio.length} / {bioLimit}</span>
          </div>
        </div>
      </fieldset>
      <div className={cn("flex flex-wrap items-center justify-between gap-3 border-t pt-4",
        pending && "max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-10 max-md:bg-card max-md:px-4 max-md:pt-2 max-md:pb-[max(.5rem,env(safe-area-inset-bottom))]")}>
        <p role={feedback?.error ? "alert" : "status"} className="text-sm text-foreground/75">{feedback?.text || (canSave ? "Unsaved changes" : "All changes saved")}</p>
        <Button type="submit" className="min-h-11 text-background" disabled={disabled || !canSave}>
          {disabled ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  )
}
