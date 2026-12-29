"use client"

import { cn } from "@/lib/utils"
import { NavItem } from "../types"

export function Sidebar({ activeSection, navItems, onSectionClick }: {
  activeSection: string
  navItems: readonly NavItem[]
  onSectionClick: (id: string) => void
}) {
  return (
    <nav aria-label="Settings categories" className="grid grid-cols-2 gap-1.5 self-start rounded-xl border bg-sidebar p-1.5 sm:grid-cols-4 md:grid-cols-1 md:p-2">
      {navItems.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" aria-current={activeSection === id ? "true" : undefined}
          aria-controls={id} onClick={() => onSectionClick(id)}
          className={cn("flex min-h-11 items-center gap-2 rounded-lg border border-transparent px-2 text-left text-sm font-medium text-foreground/75 hover:bg-secondary focus-visible:outline-2 focus-visible:outline-ring md:px-3",
            activeSection === id && "border-primary/25 bg-primary/10 text-foreground")}>
          <Icon size={16} className={activeSection === id ? "text-primary" : undefined} /> {label}
        </button>
      ))}
    </nav>
  )
}
