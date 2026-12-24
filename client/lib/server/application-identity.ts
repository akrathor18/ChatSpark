import "server-only";
import { uuid } from "../transition-id";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { applicationCookieName, isSessionToken, proxyHeaders, trustedBackend } from "./application-session";

type Identity =
    | { kind: "authenticated"; accountId: string; issuance: string; transitionId: string; isOnboarded: boolean; expiresAt?: number }
    | { kind: "unauthenticated" | "unavailable" };

export const verifyApplicationIdentity = cache(async (): Promise<Identity> => {
    const token = (await cookies()).get(applicationCookieName())?.value;
    if (!isSessionToken(token)) return { kind: "unauthenticated" };
    try {
        const response = await fetch(new URL("users/me", trustedBackend()), {
            headers: proxyHeaders(await headers(), token),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(9000),
        });
        if (response.headers.has("X-ChatSpark-Proxy-Rejected")) return { kind: "unavailable" };
        if (response.status === 401 || response.status === 403) {
            const { code } = await response.json();
            return { kind: ["AUTH_MISSING", "AUTH_INVALID", "AUTH_EXPIRED", "AUTH_ACCOUNT_DELETED"].includes(code)
                ? "unauthenticated" : "unavailable" };
        }
        if (!response.ok) return { kind: "unavailable" };
        const { id, isOnboarded, issuance, transitionId } = await response.json();
        if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id) ||
            typeof isOnboarded !== "boolean" || !uuid(issuance) || !uuid(transitionId)) return { kind: "unavailable" };
        // The upstream has authenticated this exact token. Only expose its expiry.
        const { exp } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
        const expiresAt = exp * 1000;
        return { kind: "authenticated", accountId: id.toLowerCase(), issuance, transitionId, isOnboarded,
            ...(typeof exp === "number" && Number.isSafeInteger(expiresAt) && { expiresAt }) };
    } catch {
        return { kind: "unavailable" };
    }
});
