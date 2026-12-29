"use client"

import Link from "next/link"
import { Sparkles } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import Footer from "@/components/landingPage/Footer"

export type Section = [id: string, title: string, ...paragraphs: string[]]

export default function LegalDocument({ privacy, intro, sections }: { privacy?: boolean; intro: string; sections: Section[] }) {
  const [active, setActive] = useState(sections[0][0])
  const mobile = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const headings = sections.map(([id]) => document.getElementById(id))
    function sync() {
      const atEnd = Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight
      const current = atEnd ? headings.at(-1) : headings.filter(el => el && el.getBoundingClientRect().top <= 100).pop()
      setActive(current?.id ?? sections[0][0])
    }
    sync()
    window.addEventListener("scroll", sync, { passive: true })
    window.addEventListener("resize", sync)
    return () => { window.removeEventListener("scroll", sync); window.removeEventListener("resize", sync) }
  }, [sections])
  const title = privacy ? "Privacy Policy" : "Terms of Service"
  const contents = <ol className="space-y-1">{sections.map(([id, label], i) =>
    <li key={id}><a href={`#${id}`} aria-current={active === id ? "location" : undefined}
      onClick={() => { if (mobile.current) mobile.current.open = false }}
      className="flex gap-3 border-l-2 border-transparent px-3 py-1 text-sm text-slate-400 hover:text-white aria-[current=location]:border-blue-400 aria-[current=location]:text-blue-300">
      <span className="font-mono text-xs leading-5">{String(i+1).padStart(2,"0")}</span>{label}</a></li>)}</ol>
  return <div className="bg-[#0b0d11] text-slate-100">
    <header className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 border-b border-white/10 px-6 py-5">
      <Link href="/" className="flex items-center gap-2 font-semibold"><span className="rounded-lg bg-blue-600 p-2"><Sparkles size={17}/></span>ChatSpark</Link>
      <nav aria-label="Legal documents" className="flex gap-4 text-sm text-slate-400"><Link href="/privacy" aria-current={privacy ? "page" : undefined} className="aria-[current=page]:text-blue-300">Privacy</Link><Link href="/terms" aria-current={!privacy ? "page" : undefined} className="aria-[current=page]:text-blue-300">Terms</Link></nav>
    </header>
    <main className="mx-auto max-w-6xl px-6 pb-24">
      <div className="border-b border-white/10 py-12 md:py-20"><p className="mb-4 font-mono text-xs text-blue-300">Last updated · May 30, 2026</p><h1 className="text-5xl font-semibold tracking-[-.06em] md:text-7xl">{title}</h1><p className="mt-5 max-w-2xl text-lg leading-relaxed text-slate-300">{intro}</p></div>
      <details ref={mobile} className="border-b border-white/10 py-4 lg:hidden"><summary className="cursor-pointer font-medium">On this page</summary><nav className="pt-3" aria-label="Section navigation">{contents}</nav></details>
      <div className="lg:grid lg:grid-cols-[245px_minmax(0,1fr)] lg:gap-14">
        <nav aria-label="Section navigation" className="sticky top-6 mt-10 hidden max-h-[88vh] self-start overflow-auto lg:block"><p className="mb-4 text-sm font-semibold">On this page</p>{contents}</nav>
        <article className="max-w-[70ch]">{sections.map(([id,label,...paragraphs],i)=><section id={id} key={id} className="scroll-mt-6 border-b border-white/10 py-9"><h2 className="flex items-baseline gap-4 text-2xl font-semibold tracking-tight"><span className="font-mono text-sm text-blue-300">{String(i+1).padStart(2,"0")}</span>{label}</h2>{paragraphs.map(p=><p key={p} className="mt-4 leading-7 text-slate-300">{p}</p>)}{id==="contact" && <a className="mt-3 inline-block text-blue-300 underline underline-offset-4" href="mailto:ashishk.codes@gmail.com">ashishk.codes@gmail.com</a>}</section>)}</article>
      </div>
    </main><Footer/>
  </div>
}
