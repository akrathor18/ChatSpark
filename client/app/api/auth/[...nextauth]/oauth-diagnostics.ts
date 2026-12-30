import "server-only";
import type { NextAuthOptions } from "next-auth";

type ErrorLogger = NonNullable<NonNullable<NextAuthOptions["logger"]>["error"]>;

export const logOAuthError: ErrorLogger = (code, metadata) => {
    if (code !== "OAUTH_CALLBACK_ERROR" && code !== "OAUTH_CALLBACK_HANDLER_ERROR" &&
        code !== "OAUTH_PARSE_PROFILE_ERROR") {
        console.error("NextAuth error", { code: "OTHER" });
        return;
    }
    if (!metadata || !("providerId" in metadata) || metadata.providerId !== "github") {
        console.error("NextAuth error", { code });
        return;
    }

    const message = metadata.error?.message;
    const stack = metadata.error?.stack ?? "";
    const diagnostic = (() => {
        if (code === "OAUTH_CALLBACK_HANDLER_ERROR") {
            return { stage: "authorization", category: "provider_response", reason: message === "access_denied" ? "ACCESS_DENIED" : "OTHER" };
        }
        if (message === "State cookie was missing." || message === "State value could not be parsed." ||
            message === "state missing from the response" || message?.startsWith("state mismatch, expected ")) {
            return { stage: "state", category: "validation", reason: "STATE_CHECK_FAILED" };
        }
        if (message === "PKCE code_verifier cookie was missing." || message === "PKCE code_verifier value could not be parsed.") {
            return { stage: "pkce", category: "validation", reason: "VERIFIER_COOKIE_INVALID" };
        }
        if (/\b(?:Client|BaseClient)\.grant\b/.test(stack)) {
            const reason = message?.startsWith("incorrect_client_credentials") ? "CLIENT_REJECTED" :
                message?.startsWith("bad_verification_code") ? "CODE_REJECTED" :
                message?.startsWith("redirect_uri_mismatch") ? "REDIRECT_REJECTED" : "OTHER";
            return { stage: "token_exchange", category: "exchange_failed", reason };
        }
        if (/\b(?:Client|BaseClient)\.userinfo\b/.test(stack)) {
            return { stage: "userinfo", category: "request_failed", reason: "OTHER" };
        }
        if (/next-auth[\\/]providers[\\/]github\.js:\d+:\d+/.test(stack) &&
            message === "Cannot read properties of undefined (reading 'email')") {
            return { stage: "userinfo", category: "email_fallback", reason: "EMAIL_ENTRY_MISSING" };
        }
        return { stage: "callback", category: "unclassified", reason: "OTHER" };
    })();
    console.error("NextAuth error", { provider: "github", code, ...diagnostic });
};
