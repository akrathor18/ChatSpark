"use client"

import { useEffect, useRef, useState } from "react"
import { useForm } from "react-hook-form"
import { User, Bell, Shield, Lock } from "lucide-react"
import { Button } from "@/components/ui/button"
import { captureSession, isCurrentSession } from "@/lib/session"
import { useAuthStore } from "@/store/useAuthStore"
import { useUsernameAvailability } from "../hooks/useUsernameAvailability"
import { useProfile } from "../hooks/useProfile"
import { ProfileHeader } from "../components/ProfileHeader"
import { Sidebar } from "../components/Sidebar"
import { AvatarUpload } from "../components/AvatarUpload"
import { ProfileForm } from "../components/ProfileForm"
import { SettingsSection } from "../components/SettingsSection"
import { NotificationSettings } from "../components/NotificationSettings"
import { PrivacySettings } from "../components/PrivacySettings"
import { SecuritySettings } from "../components/SecuritySettings"
import { ProfileFormData, SavedPreferences } from "../types"

const categories = [
  { id: "profile", label: "Profile", icon: User, description: "Manage how you appear to other people on ChatSpark." },
  { id: "notifications", label: "Notifications", icon: Bell, description: "Choose when ChatSpark can alert you." },
  { id: "privacy", label: "Privacy", icon: Shield, description: "Control your visibility and who can contact you." },
  { id: "security", label: "Security", icon: Lock, description: "Manage your password and account access." },
] as const

export function ProfileContainer() {
  const { user, error, isLoading, getProfile } = useProfile()
  useEffect(() => {
    if (!user) void getProfile()
  }, [user, getProfile])

  if (user) return <SettingsWorkspace key={user._id} />
  return (
    <div className="min-h-dvh">
      <ProfileHeader onBack={() => true} />
      <main className="mx-auto max-w-4xl px-4 py-10">
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
        {error && !isLoading ? (
          <div role="alert" className="mt-6 rounded-xl border bg-card p-5">
            <p>Couldn’t load your settings.</p>
            <Button className="mt-3 min-h-11" variant="outline" onClick={() => void getProfile()}>Try again</Button>
          </div>
        ) : <div role="status" className="mt-6 h-44 rounded-xl border bg-card motion-safe:animate-pulse"><span className="sr-only">Loading settings</span></div>}
      </main>
    </div>
  )
}

function SettingsWorkspace() {
  const profile = useProfile()
  const { user } = profile
  const [active, setActive] = useState<(typeof categories)[number]["id"]>("profile")
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>()
  const [preferenceError, setPreferenceError] = useState("")
  const [accountError, setAccountError] = useState("")
  const [passwordDirty, setPasswordDirty] = useState(false)
  const busy = useRef(false)
  const leaving = useRef(false)
  const [isSaving, setIsSaving] = useState(false)
  const form = useForm<ProfileFormData>({
    defaultValues: { name: user.name, username: user.username, email: user.email, bio: user.bio ?? "" },
    mode: "onChange",
  })
  const { isDirty, errors } = form.formState
  const username = form.watch("username")
  const availability = useUsernameAvailability(username, username !== user.username)
  const dirty = isDirty || passwordDirty
  const confirmExit = () => !busy.current && (!dirty || window.confirm("Leave Settings and discard your unsaved changes?"))

  useEffect(() => {
    if (!dirty && !isSaving) return
    const prevent = (event: BeforeUnloadEvent) => {
      if (leaving.current) return
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [dirty, isSaving])

  const save = form.handleSubmit(async data => {
    const scope = captureSession()
    if (busy.current || !isDirty || !isCurrentSession(scope)) return
    if (data.username !== user.username && availability.usernameAvailable !== true) {
      form.setFocus("username")
      setFeedback({ text: "Choose an available username before saving.", error: true })
      return
    }
    busy.current = true
    setIsSaving(true)
    setFeedback(undefined)
    let failure = "Couldn’t save your profile. Try again."
    try {
      if (data.name !== user.name || data.bio !== (user.bio ?? "")) {
        if (!await profile.updateProfile({ name: data.name, bio: data.bio })) return
        if (!isCurrentSession(scope)) return
        form.resetField("name", { defaultValue: data.name })
        form.resetField("bio", { defaultValue: data.bio })
      }
      if (data.username !== user.username) {
        failure = "Couldn’t save your username. Your other saved changes are still applied. Try again."
        if (!await profile.updateUsername(data.username)) return
      }
      if (!isCurrentSession(scope)) return
      form.reset(data)
      setFeedback({ text: "Changes saved." })
    } catch {
      if (isCurrentSession(scope)) setFeedback({ text: failure, error: true })
    } finally {
      if (isCurrentSession(scope)) {
        busy.current = false
        setIsSaving(false)
      }
    }
  })

  const settings: SavedPreferences = {
    notifications: user.notificationSettings?.notifications ?? true,
    emailNotifications: user.notificationSettings?.emailNotifications ?? true,
    showOnlineStatus: user.privacySettings?.showOnlineStatus ?? true,
    readReceipts: user.privacySettings?.readReceipts ?? true,
  }

  async function updatePreferences(next: SavedPreferences) {
    if (busy.current) return
    busy.current = true
    setPreferenceError("")
    const scope = captureSession()
    try {
      const ok = active === "notifications"
        ? await profile.updateNotificationSettings({ notifications: next.notifications, emailNotifications: settings.emailNotifications })
        : await profile.updatePrivacySettings({ showOnlineStatus: next.showOnlineStatus, readReceipts: next.readReceipts })
      if (!ok && isCurrentSession(scope)) setPreferenceError("Couldn’t save your preference. Try again.")
    } finally {
      if (isCurrentSession(scope)) busy.current = false
    }
  }

  async function leaveAccount(remove: boolean) {
    if (!confirmExit() || (remove && !window.confirm("Delete your account permanently? This action cannot be undone."))) return
    setAccountError("")
    const ok = remove ? await profile.deleteAccount() : await useAuthStore.getState().logout()
    if (ok) {
      leaving.current = true
      window.location.replace("/sign-in")
    } else setAccountError(remove ? "Couldn’t delete your account. Try again." : "Couldn’t sign out. Try again.")
  }

  return (
    <div className="min-h-dvh bg-background pb-[max(2rem,env(safe-area-inset-bottom))]">
      <ProfileHeader onBack={() => (leaving.current = confirmExit())} />
      <main className="mx-auto max-w-[1200px] px-3 py-6 sm:px-6 md:py-10 lg:px-8">
        <h1 className="text-3xl font-semibold tracking-[-.045em] md:text-4xl">Settings</h1>
        <div className="mt-5 grid gap-4 md:grid-cols-[11rem_minmax(0,1fr)] md:gap-7 lg:mt-8 lg:grid-cols-[13rem_minmax(0,1fr)]">
          <Sidebar activeSection={active} navItems={categories} onSectionClick={id => {
            setPreferenceError("")
            setActive(id as typeof active)
          }} />
          <div className="min-w-0">
            {categories.map(({ id, label, description }) => (
              <SettingsSection key={id} id={id} title={label} description={description} hidden={active !== id}>
                {id === "profile" && (
                  <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
                    <AvatarUpload
                      avatar={user.avatar} name={user.name} username={user.username}
                      disabled={isSaving || profile.isLoading}
                      upload={profile.uploadProfilePic} remove={profile.removeProfilePic}
                    />
                    <div className="min-w-0 rounded-xl border bg-card p-4 sm:p-6">
                      <h3 className="mb-5 text-lg font-semibold tracking-tight">Profile details</h3>
                      <ProfileForm register={form.register} control={form.control} errors={errors} watchedUsername={username}
                        initialUsername={user.username} {...availability} onSubmit={save} disabled={isSaving}
                        canSave={isDirty} feedback={feedback} />
                    </div>
                  </div>
                )}
                {(id === "notifications" || id === "privacy") && active === id && (
                  <div className="max-w-2xl rounded-xl border bg-card p-4 sm:p-6">
                    {id === "notifications" ? <NotificationSettings settings={settings} setSettings={updatePreferences} disabled={profile.isLoading} /> :
                      <PrivacySettings settings={settings} setSettings={updatePreferences} disabled={profile.isLoading} />}
                    {preferenceError && <p role="alert" className="mt-4 text-sm text-foreground">{preferenceError}</p>}
                  </div>
                )}
                {id === "security" && <SecuritySettings onDirtyChange={setPasswordDirty} onPasswordSubmit={profile.changePassword}
                  onSignOut={() => void leaveAccount(false)} onDeleteAccount={() => void leaveAccount(true)}
                  activityError={accountError} isLoading={profile.isLoading} />}
              </SettingsSection>
            ))}
          </div>
        </div>
      </main>
    </div>
  )
}
