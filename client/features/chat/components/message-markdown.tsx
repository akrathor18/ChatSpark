import React from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { cn } from "@/lib/utils"
import { CodeBlock } from "./message-code-block"

export default function MessageMarkdown({ content, isSent }: { content: string; isSent: boolean }) {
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
}
