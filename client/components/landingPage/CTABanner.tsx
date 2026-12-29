import Link from "next/link"
import { ArrowRight } from "lucide-react"
export default function CTABanner() {
  return <section className="flex flex-wrap items-center justify-between gap-6 border-t border-white/10 pt-12"><h2>Start a conversation.</h2><Link href="/sign-up" className="inline-flex items-center gap-3 rounded-lg bg-blue-500 px-5 py-3 font-semibold text-slate-950 hover:bg-blue-400">Get started <ArrowRight size={16}/></Link></section>
}
