"use client"
import { captureSession, isCurrentSession, sessionTimeout } from "@/lib/session";

import React, { useState, memo } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter"
import { atomDark as atomOneDark } from "react-syntax-highlighter/dist/esm/styles/prism"

import hljs from "highlight.js"
import { Copy, Check, Terminal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

interface MessageContentProps {
  content: string
  isSent: boolean
}

export function detectRawCode(text: string): { isCode: boolean; language: string } {
  const trimmed = text.trim()

  if (!trimmed || trimmed.startsWith("```")) return { isCode: false, language: "" }

  const containsUrl = /(https?:\/\/[^\s]+)/g.test(trimmed)

  if (containsUrl) {
    return {
      isCode: false,
      language: "",
    }
  }

  try {
    const result = hljs.highlightAuto(trimmed)

    // Line count helps weight the decision
    const lineCount = trimmed.split("\n").length

    const isCodeBlock = lineCount > 1
      ? result.relevance > 5 || result.language === "jsx" || result.language === "typescript"
      : result.relevance > 10


    const hasBracesOrControl = /[{};[\]()|]/.test(trimmed) || /^(if|for|while|import|export|class|function|def|fn|const|let)\s/.test(trimmed)

    if (isCodeBlock || (result.relevance > 2 && hasBracesOrControl)) {
      return {
        isCode: true,
        language: result.language || "text"
      }
    }
  } catch (err) {
    console.error("Language detection error:", err)
  }

  return { isCode: false, language: "" }
}

export const MessageContent = memo(({ content, isSent }: MessageContentProps) => {
  const { isCode, language } = detectRawCode(content)

  // 1. If raw code detected, skip ReactMarkdown entirely and render directly
  if (isCode) {
    return <CodeBlock language={language} value={content.trim()} />
  }

  // 2. Skip Markdown for Plain Text (Performance improvement)
  const isMarkdown = /[`*_#>-]/.test(content)
  if (!isMarkdown) {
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

    return (
      <div
        className={cn(
          "prose prose-sm min-w-0 max-w-none dark:prose-invert",
          "prose-p:leading-relaxed prose-pre:my-2 prose-pre:p-0 prose-pre:bg-transparent",
          "prose-code:text-inherit prose-code:bg-black/10 prose-code:px-1 prose-code:py-0.5 prose-code:rounded prose-code:before:content-none prose-code:after:content-none",
          "text-foreground"
        )}
        suppressHydrationWarning
      >
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            pre({ children }) {
              if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(children)) {
                return <CodeBlock language={children.props.className?.match(/language-([^\s]+)/)?.[1] ?? ""}
                  value={String(children.props.children ?? "").replace(/\n$/, "")} />
              }
              return <pre className="overflow-auto">{children}</pre>
            },

            table: ({ children }) => <div className="max-w-full overflow-x-auto" role="region" aria-label="Message table" tabIndex={0}><table>{children}</table></div>,

            p: ({ children }) => (
              <p className="mb-1 last:mb-0">{children}</p>
            ),
            a: ({ href, children }) => (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  "underline underline-offset-4 transition-colors break-all",
                  isSent ? "text-foreground hover:text-primary" : "text-primary hover:text-primary/80"
                )}
              >
                {children}
              </a>
            ),
            ul: ({ children }) => (
              <ul className="mb-2 list-disc pl-4 last:mb-0">{children}</ul>
            ),
            ol: ({ children }) => (
              <ol className="mb-2 list-decimal pl-4 last:mb-0">{children}</ol>
            ),
            li: ({ children }) => <li className="mb-1">{children}</li>,
            blockquote: ({ children }) => (
              <blockquote className="border-l-2 border-primary/30 pl-3 italic opacity-80">
                {children}
              </blockquote>
            ),
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
    )
})

MessageContent.displayName = "MessageContent"

interface CodeBlockProps {
  language: string
  value: string
}

const CodeBlock = memo(({ language, value }: CodeBlockProps) => {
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
        {isVisible ? (
          <SyntaxHighlighter
            language={language || "text"}
            style={atomOneDark}
            customStyle={{
              margin: 0,
              padding: "1rem",
              fontSize: "13px",
              background: "transparent",
              lineHeight: "1.6",
            }}
            codeTagProps={{
              style: {
                fontFamily: "var(--font-mono)",
              },
            }}
          >
            {value}
          </SyntaxHighlighter>
        ) : (
          <pre className="m-0 whitespace-pre bg-transparent p-4 font-mono text-[13px] leading-[1.6]">{value}</pre>
        )}
      </div>
    </div>
  )
})

CodeBlock.displayName = "CodeBlock"
