import "server-only";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import { isLoopbackHttp, localProductionHttp } from "./local-http";

export const applicationCookieName = () => process.env.NODE_ENV === "production"
    ? "__Host-chatspark-session" : "chatspark-session-dev";

export function frontendOrigin() {
    const value = process.env.NEXTAUTH_URL;
    if (!value) throw new Error("Missing application origin");
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) ||
        (process.env.NODE_ENV === "production" && url.protocol !== "https:" && !localProductionHttp()) ||
        url.username || url.password) throw new Error("Invalid application origin");
    return url.origin;
}

export function trustedBackend() {
    const value = process.env.AUTH_BACKEND_URL;
    if (!value) throw new Error("Missing backend API base");
    const url = new URL(value);
    const localHttp = isLoopbackHttp(url) && (process.env.NODE_ENV !== "production" || localProductionHttp());
    if ((url.protocol !== "https:" && !localHttp) || url.username || url.password ||
        url.search || url.hash || url.pathname.replace(/\/$/, "") !== "/api") {
        throw new Error("Invalid backend API base");
    }
    return new URL("/api/", url.origin);
}

export function clientAddress(headers: Headers) {
    const address = process.env.VERCEL === "1" ? headers.get("x-vercel-forwarded-for") :
        (process.env.NODE_ENV !== "production" || localProductionHttp() ? "127.0.0.1" : null);
    if (!address || !isIP(address)) throw new Error("Missing verified client address");
    return address;
}

export function isSessionToken(value: unknown): value is string {
    return typeof value === "string" && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value);
}

export function proxyHeaders(headers: Headers, token?: string) {
    const secret = process.env.API_PROXY_SECRET;
    if (!secret || !/^[!-~]{32,}$/.test(secret)) throw new Error("Gateway unavailable");
    const upstream = new Headers({
        "X-ChatSpark-Proxy": secret,
        "X-ChatSpark-Client-IP": clientAddress(headers),
        "X-ChatSpark-Origin": frontendOrigin(),
    });
    if (isSessionToken(token)) upstream.set("Cookie", `token=${token}`);
    return upstream;
}

export const noStoreHeaders = {
    "Cache-Control": "private, no-store, max-age=0",
    "CDN-Cache-Control": "no-store",
    "Vercel-CDN-Cache-Control": "no-store",
};

function cookieOptions(maxAge: number) {
    return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge };
}

export function setApplicationCookie(response: NextResponse, token: unknown) {
    if (!isSessionToken(token)) throw new Error("Malformed upstream session");
    // Read expiry only to bound cookie lifetime. Render verifies the signature and account.
    const { exp } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const remaining = Math.floor(exp - Date.now() / 1000);
    if (typeof exp !== "number" || !Number.isFinite(remaining) || remaining <= 0 ||
        remaining > 7 * 24 * 60 * 60) throw new Error("Invalid upstream session lifetime");
    response.cookies.set(applicationCookieName(), token, cookieOptions(remaining));
    response.cookies.set("token", "", cookieOptions(0));
}

export function clearApplicationCookie(response: NextResponse) {
    response.cookies.set(applicationCookieName(), "", cookieOptions(0));
    response.cookies.set("token", "", cookieOptions(0));
}
