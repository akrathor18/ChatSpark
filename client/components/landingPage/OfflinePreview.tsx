"use client"

import { useState } from "react"
import { CheckCheck, WifiOff } from "lucide-react"
import styles from "@/app/homepage.module.css"

export default function OfflinePreview() {
  const [connected, setConnected] = useState(false)
  return <section className={styles.offline}>
    <div><small>Preview · Unreleased</small><h2>When the connection drops.</h2><p>Offline messaging is awaiting production rollout and acceptance testing.</p></div>
    <div className={styles.queue}>
      <b>“I’ll send the final colors.”</b>
      <span role="status">{connected ? <><CheckCheck size={15}/> Reconnected · Delivered automatically</> : <><WifiOff size={15}/> Offline · Queued</>}</span>
      <button type="button" className="mt-4 cursor-pointer text-sm text-blue-300 underline underline-offset-4 hover:text-blue-200" onClick={() => setConnected(!connected)}>{connected ? "Replay preview" : "Simulate reconnection"}</button>
    </div>
  </section>
}
