import React, { lazy, memo, Suspense, useState } from "react"
import { Copy, Check, Terminal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { captureSession, isCurrentSession, sessionTimeout } from "@/lib/session"

const HighlightedCode = lazy(() => import("./message-highlighting").catch(() => ({
  default: ({ fallback }: { fallback: React.ReactNode }) => fallback,
})))

interface CodeBlockProps {
  language: string
  value: string
}

export const CodeBlock = memo(({ language, value }: CodeBlockProps) => {
  const [copyState, setCopyState] = useState<"copied" | "failed" | null>(null)
  const [isVisible, setIsVisible] = useState(false)
  const containerRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true)
          observer.disconnect()
        }
      },
      { threshold: 0.1 }
    )

    if (containerRef.current) {
      observer.observe(containerRef.current)
    }

    return () => observer.disconnect()
  }, [])

  const copyToClipboard = async () => {
    const scope = captureSession()
    if (!isCurrentSession(scope)) return
    try {
      await navigator.clipboard.writeText(value)
      if (isCurrentSession(scope)) setCopyState("copied")
    } catch {
      if (isCurrentSession(scope)) setCopyState("failed")
    }
    sessionTimeout(scope, () => setCopyState(null), 2500)
  }

  const plainCode = <pre className="m-0 whitespace-pre bg-transparent p-4 font-mono text-[13px] leading-[1.6]"><code>{value}</code></pre>

  return (
    <div className="group relative my-1 max-w-full min-w-0 overflow-hidden rounded-lg border bg-background">
      {/* Header */}
      <div className="flex min-w-0 items-center justify-between gap-2 border-b bg-card pl-3">
        <div className="flex min-w-0 items-center gap-2">
          <Terminal className="size-3.5 shrink-0 text-primary" />
          <span className="truncate font-mono text-xs text-foreground/75">
            {language || "code"}
          </span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={copyToClipboard}
          aria-label="Copy code"
          className="size-11 shrink-0 rounded-md text-foreground/75 hover:bg-secondary hover:text-foreground"
        >
          {copyState === "copied" ? (
            <Check className="h-3.5 w-3.5 text-online" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </Button>
      </div>
      <p role="status" className={copyState === "failed" ? "px-3 py-1 text-xs" : "sr-only"}>
        {copyState === "copied" ? "Code copied." : copyState === "failed" ? "Couldn’t copy code. Select it to copy it manually." : ""}
      </p>

      {/* Code */}
      <div
        ref={containerRef}
        role="region"
        aria-label={language ? language + " code" : "Code snippet"}
        tabIndex={0}
        className="max-h-[350px] min-h-10 max-w-full overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {isVisible && language ? (
          <Suspense fallback={plainCode}>
            <HighlightedCode language={language} value={value} fallback={plainCode} />
          </Suspense>
        ) : plainCode}
      </div>
    </div>
  )
})

CodeBlock.displayName = "CodeBlock"
