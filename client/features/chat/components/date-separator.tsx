"use client"

import { memo } from "react"

interface DateSeparatorProps {
  label: string
}

export const DateSeparator = memo(({ label }: DateSeparatorProps) => {
  return (
    <div className="flex items-center justify-center px-4 py-2">
      <div className="flex-1 h-px bg-border/60" />
      <span className="mx-3 shrink-0 px-2 py-1 font-mono text-[11px] text-foreground/75">
        {label}
      </span>
      <div className="flex-1 h-px bg-border/60" />
    </div>
  )
})

DateSeparator.displayName = "DateSeparator"
