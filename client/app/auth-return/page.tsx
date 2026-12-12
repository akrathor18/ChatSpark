"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { finishOAuth } from "@/lib/browser-session";

export default function OAuthReturn() {
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        let current = true;
        void finishOAuth(new URL(window.location.href).searchParams.get("attempt")).then(ok => {
            if (!current) return;
            if (ok) window.location.replace("/chat");
            else setFailed(true);
        });
        return () => { current = false; };
    }, []);
    return failed ? <p>Sign-in could not be confirmed. <Link href="/sign-in">Sign in again</Link></p> : <p>Verifying sign-in?</p>;
}
