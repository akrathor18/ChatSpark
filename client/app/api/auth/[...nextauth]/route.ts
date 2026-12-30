import { createHmac, timingSafeEqual } from "node:crypto";
import { uuid } from "@/lib/transition-id";
import NextAuth, { type NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import GitHubProvider from "next-auth/providers/github";
import { NextRequest, NextResponse } from "next/server";
import { clientAddress, frontendOrigin, noStoreHeaders, setApplicationCookie } from "@/lib/server/application-session";
import { exchangeOAuthIdentity } from "./oauth-exchange";
import { logOAuthError } from "./oauth-diagnostics";

type Context = { params: Promise<{ nextauth: string[] }> };

const bindingCookie = process.env.NODE_ENV === "production" ? "__Host-chatspark-oauth" : "chatspark-oauth-dev";

function mac(provider: string, state: string, data: string) {
    const secret = process.env.NEXTAUTH_SECRET;
    if (!secret) throw Error("OAuth configuration unavailable");
    return createHmac("sha256", secret).update(JSON.stringify([provider, state, data])).digest("base64url");
}

function callbackAttempt(request: NextRequest, provider: string) {
    const state = request.nextUrl.searchParams.get("state");
    const parts = request.cookies.get(bindingCookie)?.value.split(".");
    if (!state || state.length > 512 || !parts || parts.length !== 3) return null;
    const [id, expires, signature] = parts;
    if (!uuid(id) || !/^\d{13}$/.test(expires) || Number(expires) <= Date.now() ||
        !/^[A-Za-z0-9_-]{43}$/.test(signature)) return null;
    return timingSafeEqual(Buffer.from(signature), Buffer.from(mac(provider, state, id + "." + expires))) ? id : null;
}

async function handler(request: NextRequest, context: Context) {
    const [action, provider] = (await context.params).nextauth;
    const isOAuthCallback = action === "callback" && (provider === "google" || provider === "github");
    const initiating = action === "signin" && request.method === "POST" && (provider === "google" || provider === "github");
    const attempt = initiating ? (await request.clone().formData()).get("transitionId") :
        isOAuthCallback ? callbackAttempt(request, provider) : null;
    const failure = () => {
        const response = NextResponse.redirect(new URL("/sign-in?error=OAuthSignIn", frontendOrigin()), { headers: noStoreHeaders });
        if (isOAuthCallback) response.cookies.set(bindingCookie, "", {
            httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0,
        });
        return response;
    };
    if ((initiating || isOAuthCallback) && !uuid(attempt)) return failure();
    const completion = isOAuthCallback ? new URL("/api/auth/complete", frontendOrigin()) : null;
    // The provider/state binding owns this handoff even if NextAuth's shared callback URL cookie changed.
    if (completion) request.nextUrl.searchParams.set("callbackUrl", completion.href);
    let exchangeToken: string | undefined;
    let completedToken: string | undefined;

    const options: NextAuthOptions = {
        providers: [
            GoogleProvider({ checks: ["state", "pkce"], clientId: process.env.GOOGLE_ID!, clientSecret: process.env.GOOGLE_SECRET! }),
            GitHubProvider({ checks: ["state", "pkce"], clientId: process.env.GITHUB_ID!, clientSecret: process.env.GITHUB_SECRET! }),
        ],
        logger: {
            error: logOAuthError,
            warn(code) { console.warn("NextAuth warning", { code }); },
            debug() {},
        },
        callbacks: {
            async signIn({ user, account, profile }) {
                if (!isOAuthCallback || !uuid(attempt) || !account || account.provider !== provider) return false;
                try {
                    exchangeToken = await exchangeOAuthIdentity(account, profile, user, clientAddress(request.headers), attempt);
                    return true;
                } catch {
                    console.warn("OAuth sign-in could not be completed");
                    return "/sign-in?error=OAuthSignIn";
                }
            },
            async jwt({ token, account, user }) {
                delete token.backendToken;
                if (isOAuthCallback && account?.provider === provider && user) completedToken = exchangeToken;
                return token;
            },
        },
    };

    // NextAuth v4 returns a Response from its App Router handler, including its own cookies.
    const response: Response = await NextAuth(options)(request, context);
    const handoff = new NextResponse(response.body, { status: response.status, headers: response.headers });
    for (const [name, value] of Object.entries(noStoreHeaders)) handoff.headers.set(name, value);
    if (isOAuthCallback) handoff.cookies.set(bindingCookie, "", {
        httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0,
    });
    if (initiating && uuid(attempt)) {
        const location = response.headers.get("location") ?? (await handoff.clone().json()).url;
        const authorization = new URL(location, frontendOrigin());
        const providerOrigin = provider === "google" ? "https://accounts.google.com" : "https://github.com";
        if (authorization.origin !== providerOrigin) return failure();
        const state = authorization.searchParams.get("state");
        if (!state || state.length > 512) return failure();
        const data = attempt + "." + (Date.now() + 900000);
        handoff.cookies.set(bindingCookie, data + "." + mac(provider, state, data), {
            httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 900,
        });
    }
    if (!completedToken || !completion || response.status < 300 || response.status >= 400 ||
        response.headers.get("location") !== completion.href) {
        return handoff;
    }

    try {
        if (!uuid(attempt)) return failure();
        const destination = new URL(completion.href);
        destination.searchParams.set("attempt", attempt);
        handoff.headers.set("Location", destination.href);
        handoff.headers.set("Referrer-Policy", "no-referrer");
        setApplicationCookie(handoff, completedToken);
        return handoff;
    } catch {
        const failure = NextResponse.redirect(new URL("/sign-in?error=OAuthSignIn", frontendOrigin()));
        for (const [name, value] of Object.entries(noStoreHeaders)) failure.headers.set(name, value);
        return failure;
    }
}

export { handler as GET, handler as POST };
