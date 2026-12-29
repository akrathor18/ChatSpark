import type { ReactNode } from "react"

export function SettingsSection({ id, title, description, hidden, children }: {
  id: string
  title: string
  description: string
  hidden: boolean
  children: ReactNode
}) {
  return (
    <section id={id} hidden={hidden} aria-labelledby={id + "-heading"}>
      <div className="mb-5">
        <h2 id={id + "-heading"} className="text-2xl font-semibold tracking-[-.035em]">{title}</h2>
        <p className="mt-1 text-sm text-foreground/70">{description}</p>
      </div>
      {children}
    </section>
  )
}
