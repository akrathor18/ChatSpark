import hljs from "highlight.js/lib/core"
import bash from "highlight.js/lib/languages/bash"
import c from "highlight.js/lib/languages/c"
import cpp from "highlight.js/lib/languages/cpp"
import csharp from "highlight.js/lib/languages/csharp"
import css from "highlight.js/lib/languages/css"
import go from "highlight.js/lib/languages/go"
import java from "highlight.js/lib/languages/java"
import javascript from "highlight.js/lib/languages/javascript"
import json from "highlight.js/lib/languages/json"
import kotlin from "highlight.js/lib/languages/kotlin"
import php from "highlight.js/lib/languages/php"
import python from "highlight.js/lib/languages/python"
import ruby from "highlight.js/lib/languages/ruby"
import rust from "highlight.js/lib/languages/rust"
import sql from "highlight.js/lib/languages/sql"
import swift from "highlight.js/lib/languages/swift"
import typescript from "highlight.js/lib/languages/typescript"
import xml from "highlight.js/lib/languages/xml"
import yaml from "highlight.js/lib/languages/yaml"
import "highlight.js/styles/atom-one-dark.css"
import type { ReactNode } from "react"

for (const [name, grammar] of Object.entries({
  bash, c, cpp, csharp, css, go, java, javascript, json, kotlin, php, python, ruby, rust, sql, swift, typescript, xml, yaml,
})) {
  hljs.registerLanguage(name, grammar)
}

export function detectRawCode(text: string): string | null {
  const { language, relevance } = hljs.highlightAuto(text)
  const multiline = text.includes("\n")
  const hasCodeSyntax = /[{};[\]()|]/.test(text) ||
    /^(if|for|while|import|export|class|function|def|fn|const|let)\s/.test(text)

  if ((multiline ? relevance > 5 || language === "typescript" : relevance > 10) ||
    (relevance > 2 && hasCodeSyntax)) {
    return language ?? null
  }
  return null
}

export default function HighlightedCode({ language, value, fallback }: { language: string; value: string; fallback: ReactNode }) {
  if (!hljs.getLanguage(language)) return fallback

  // Highlight.js escapes message text and emits only its own token markup.
  const { value: markup } = hljs.highlight(value, { language, ignoreIllegals: true })
  return (
    <pre className="m-0 whitespace-pre bg-transparent p-4 font-mono text-[13px] leading-[1.6]">
      <code className="hljs !overflow-visible !bg-transparent !p-0" dangerouslySetInnerHTML={{ __html: markup }} />
    </pre>
  )
}
