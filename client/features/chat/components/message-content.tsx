"use client"

import React, { lazy, memo, Suspense, useEffect, useState } from "react"
import { cn } from "@/lib/utils"
import { CodeBlock } from "./message-code-block"

const Markdown = lazy(() => import("./message-markdown").catch(() => ({ default: PlainText })))

interface MessageContentProps {
  content: string
  isSent: boolean
}

export function useRawCodeLanguage(content: string): string | null {
  const [result, setResult] = useState<{ content: string; language: string | null } | null>(null)

  useEffect(() => {
    const text = content.trim()
    if (!text || text.startsWith("```") || /https?:\/\/[^\s]+/.test(text) ||
      !(/[{};[\]()|=<>]/.test(text) || /^(if|for|while|import|export|class|function|def|fn|const|let)\s/.test(text) ||
        /\n[^\S\n]+\S/.test(text))) return

    let current = true
    void import("./message-highlighting").then(({ detectRawCode }) => {
      if (current) setResult({ content, language: detectRawCode(text) })
    }).catch(() => {})
    return () => { current = false }
  }, [content])

  return result?.content === content ? result.language : null
}

function PlainText({ content, isSent }: MessageContentProps) {
  return (
    <div className="min-w-0 text-foreground">
      <p className="whitespace-pre-wrap leading-relaxed">
        {content.split(/(https?:\/\/[^\s]+)/g).map((part, index) => {
          const isUrl = /^https?:\/\/[^\s]+$/.test(part)

          if (isUrl) {
            return (
              <a
                key={index}
                href={part}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  "underline underline-offset-4 break-all transition-colors",
                  isSent ? "text-foreground hover:text-primary" : "text-primary hover:text-primary/80"
                )}
              >
                {part}
              </a>
            )
          }

          return <React.Fragment key={index}>{part}</React.Fragment>
        })}
      </p>
    </div>
  )
}

export const MessageContent = memo(({ content, isSent, codeLanguage }: MessageContentProps & { codeLanguage: string | null }) => {
  if (codeLanguage) return <CodeBlock language={codeLanguage} value={content.trim()} />

  const plain = <PlainText content={content} isSent={isSent} />
  if (!/[`*_#>-]/.test(content)) return plain
  return <Suspense fallback={plain}><Markdown content={content} isSent={isSent} /></Suspense>
})

MessageContent.displayName = "MessageContent"
