import NextAuth, { type NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import GitHubProvider from "next-auth/providers/github";
import { NextRequest, NextResponse } from "next/server";
import { clientAddress, frontendOrigin, noStoreHeaders, setApplicationCookie } from "@/lib/server/application-session";
import { exchangeOAuthIdentity } from "./oauth-exchange";

type Context = { params: Promise<{ nextauth: string[] }> };

async function handler(request: NextRequest, context: Context) {
    const [action, provider] = (await context.params).nextauth;
    const isOAuthCallback = action === "callback" && (provider === "google" || provider === "github");
    let exchangeToken: string | undefined;
    let completedToken: string | undefined;

    const options: NextAuthOptions = {
        providers: [
            GoogleProvider({ clientId: process.env.GOOGLE_ID!, clientSecret: process.env.GOOGLE_SECRET! }),
            GitHubProvider({ clientId: process.env.GITHUB_ID!, clientSecret: process.env.GITHUB_SECRET! }),
        ],
        logger: {
            error(code) { console.error("NextAuth error", { code }); },
            warn(code) { console.warn("NextAuth warning", { code }); },
            debug() {},
        },
        callbacks: {
            async signIn({ user, account, profile }) {
                if (!isOAuthCallback || !account || account.provider !== provider) return false;
                try {
                    exchangeToken = await exchangeOAuthIdentity(account, profile, user, clientAddress(request.headers));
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
    if (!completedToken || response.status < 300 || response.status >= 400 ||
        response.headers.get("location") !== new URL("/api/auth/complete", frontendOrigin()).href) {
        return handoff;
    }

    try {
        setApplicationCookie(handoff, completedToken);
        return handoff;
    } catch {
        const failure = NextResponse.redirect(new URL("/sign-in?error=OAuthSignIn", frontendOrigin()));
        for (const [name, value] of Object.entries(noStoreHeaders)) failure.headers.set(name, value);
        return failure;
    }
}

export { handler as GET, handler as POST };
