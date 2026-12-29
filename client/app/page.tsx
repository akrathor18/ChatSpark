import Link from "next/link"
import { ArrowDown, ArrowRight, CheckCheck, Code2, CornerUpLeft, LockKeyhole, MessageSquare, Radio, Search, Sparkles } from "lucide-react"
import OfflinePreview from "@/components/landingPage/OfflinePreview"
import TechStack from "@/components/landingPage/TechStack"
import CTABanner from "@/components/landingPage/CTABanner"
import Footer from "@/components/landingPage/Footer"
import styles from "./homepage.module.css"

const github = "https://github.com/akrathor18/chatSpark/"

function CodeSample() {
  return <div className={styles.snippet}>
    <div><Code2 size={14} /> theme.ts</div>
    <pre><code><em>export const</em> theme = {"{"}{"\n"}  accent: <strong>&quot;#579aff&quot;</strong>,{"\n"}  mode: <strong>&quot;dark&quot;</strong>{"\n"}{"}"}</code></pre>
  </div>
}

function ConversationPreview() {
  return <figure className={styles.preview} aria-label="Sample ChatSpark conversation">
    <aside className={styles.sidebar}>
      <div className={styles.railTitle}><MessageSquare size={16}/> Messages <Search size={14}/></div>
      {["Mira Ellis", "Leo Park", "Nora Kim"].map((name,i) => <div className={styles.contact} key={name}>
        <span className={styles.avatar} data-tone={i}>{name[0]}</span>
        <div><b>{name}</b><small>{["Love the new accent.", "See you at the review!", "Pushed the update."][i]}</small></div>
      </div>)}
    </aside>
    <div className={styles.thread}>
      <div className={styles.threadHead}><span className={styles.avatar}>M</span><div><b>Mira Ellis</b><small><i/> Online</small></div><LockKeyhole size={15}/></div>
      <div className={styles.transcript}>
        <small>Mira Ellis · 10:42</small><p>Here’s the color we landed on.</p>
        <CodeSample/>
        <div className={styles.answer}><small><CornerUpLeft size={12}/> Mira Ellis · theme.ts</small>Love the new accent.</div>
        <small className={styles.read}><CheckCheck size={14}/> Read · 10:43</small>
      </div>
    </div>
  </figure>
}

export default function LandingPage() {
  return <div className={styles.home}>
    <header className={styles.nav}>
      <Link href="/" className={styles.brand}><span><Sparkles size={18}/></span>ChatSpark</Link>
      <nav aria-label="Homepage"><Link href="#features">Features</Link><a href={github}>GitHub</a><Link href="#roadmap">Roadmap</Link></nav>
      <div><Link href="/sign-in">Sign in</Link><Link className={styles.navButton} href="/sign-up">Get started</Link></div>
    </header>
    <main>
      <section className={styles.hero}>
        <h1>Great conversations.<br/><span>Without the distractions.</span></h1>
        <p>Real-time messaging, effortless code sharing, and a cleaner way to stay connected.</p>
        <div className={styles.actions}><Link href="/sign-up">Get started <ArrowRight size={16}/></Link><Link href="#features">Explore features <ArrowDown size={15}/></Link></div>
        <ConversationPreview/>
      </section>
      <div className={styles.body}>
        <section id="features"><h2>Inside the conversation.</h2>
          <div className={styles.bento}>
            <article><Code2/><h3>Code that reads like code.</h3><p>Share a snippet with its indentation and syntax highlighting intact.</p><CodeSample/></article>
            <article><Radio/><h3>In real time.</h3><p>See a reply take shape with typing indicators and read receipts.</p><div className={styles.typing}><span>•••</span> Mira is typing</div></article>
            <article><CornerUpLeft/><h3>Keep the context.</h3><blockquote>Which accent should we ship?</blockquote><p>The blue one. <small>Edited</small></p></article>
            <article><LockKeyhole/><h3>Private by design.</h3><p>Conversation membership controls message access. The server encrypts message content at rest. Sign in with email, Google, or GitHub.</p></article>
          </div>
        </section>
        <OfflinePreview/>
        <TechStack/>
        <section id="roadmap"><h2>Product roadmap.</h2>{[
          ["Available", "Developer chat", "Share highlighted code, reply in context, and edit a message."],
          ["In testing", "Offline delivery", "Queue a message and automatically deliver it when access is reverified after reconnecting."],
          ["Planned", "Message reactions", "Acknowledge a message without adding another reply."],
        ].map(([state,title,detail])=><div className={styles.road} key={title}><small>{state}</small><h3>{title}</h3><p>{detail}</p></div>)}</section>
        <CTABanner/>
      </div>
    </main><Footer/>
  </div>
}
