import Link from "next/link"
import { Sparkles } from "lucide-react"
export default function Footer() {
  return <footer className="mx-auto flex max-w-6xl flex-wrap items-center gap-6 border-t border-white/10 px-6 py-8 text-sm text-slate-400"><Link href="/" className="mr-auto flex items-center gap-2 font-semibold text-white"><Sparkles size={16} className="text-blue-400"/>ChatSpark</Link><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><a href="https://github.com/akrathor18/chatSpark/">GitHub</a></footer>
}
