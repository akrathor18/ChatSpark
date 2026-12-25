import "server-only";
import { isIP } from "node:net";
import type { Account, User } from "next-auth";
import { isLoopbackHttp, localProductionHttp } from "@/lib/server/local-http";

function record(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

async function verifiedGitHubEmail(accessToken: string) {
    const response = await fetch("https://api.github.com/user/emails", {
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/vnd.github+json",
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return undefined;
    const data: unknown = await response.json();
    if (!Array.isArray(data)) return undefined;
    const verified = data.map(record).filter(
        (entry): entry is Record<string, unknown> & { email: string } =>
            entry.verified === true && typeof entry.email === "string" && entry.email.length > 0,
    );
    return (verified.find(entry => entry.primary === true) ?? verified[0])?.email;
}

export async function exchangeOAuthIdentity(account: Account, profile: unknown, user: User, clientIp: string, transitionId: string) {
    const base = process.env.AUTH_BACKEND_URL;
    const secret = process.env.OAUTH_EXCHANGE_SECRET;
    if (!isIP(clientIp) || !base || !secret || !/^[!-~]{32,}$/.test(secret)) throw new Error("OAuth exchange is unavailable");

    const destination = new URL(`${base.replace(/\/+$/, "")}/auth/oauth`);
    const localHttp = isLoopbackHttp(destination) && (process.env.NODE_ENV !== "production" || localProductionHttp());
    if ((destination.protocol !== "https:" && !localHttp) ||
        destination.username || destination.password || destination.search || destination.hash) {
        throw new Error("OAuth exchange is unavailable");
    }

    const { provider, providerAccountId, access_token: accessToken } = account;
    const claims = record(profile);
    let email: string | undefined;
    if (provider === "google" && claims.sub === providerAccountId && claims.email_verified === true) {
        if (typeof claims.email === "string") email = claims.email;
    } else if (provider === "github" && typeof accessToken === "string" &&
        typeof claims.id === "number" && Number.isSafeInteger(claims.id) &&
        String(claims.id) === providerAccountId) {
        email = await verifiedGitHubEmail(accessToken);
    }
    if (!providerAccountId || !email) throw new Error("OAuth identity could not be verified");

    const response = await fetch(destination, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-OAuth-Exchange-Secret": secret,
            "X-ChatSpark-Client-IP": clientIp,
        },
        body: JSON.stringify({
            provider, providerAccountId, transitionId, email, emailVerified: true,
            name: user.name, image: user.image,
        }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
        console.warn("OAuth exchange rejected", { status: response.status });
        throw new Error("OAuth sign-in could not be completed");
    }
    const { token } = record(await response.json());
    if (typeof token !== "string" || !token) throw new Error("OAuth exchange did not establish a session");
    return token;
}
