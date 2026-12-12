import { ownsPending } from "./transition-record";

// NextAuth v4's JSON redirect flow, with a bounded request and a final intent
// check before a provider navigation. Its handler still validates CSRF/state/PKCE.
async function postAction(action: string, id: string, fields: Record<string, string>) {
    const signal = AbortSignal.timeout(10000);
    const csrf = await fetch("/api/auth/csrf", { cache: "no-store", redirect: "error", signal });
    if (!csrf.ok) throw Error("Social sign-in is temporarily unavailable.");
    const { csrfToken } = await csrf.json();
    if (typeof csrfToken !== "string" || !csrfToken || !ownsPending(id)) throw Error("Sign-in attempt ended.");
    const response = await fetch("/api/auth/" + action, { method: "POST", cache: "no-store", redirect: "error",
        signal, body: new URLSearchParams({ csrfToken, json: "true", ...fields }) });
    if (!response.ok) throw Error("The provider request could not be confirmed.");
    return response;
}

export async function startProvider(provider: "google" | "github", id: string) {
    const response = await postAction("signin/" + provider, id, { callbackUrl: "/api/auth/complete", transitionId: id });
    const { url } = await response.json();
    const destination = new URL(url);
    const origin = provider === "google" ? "https://accounts.google.com" : "https://github.com";
    if (destination.origin !== origin || !ownsPending(id)) throw Error("Sign-in attempt ended.");
    window.location.assign(destination.href);
}

export async function clearProviderSession(id: string) {
    // Application logout is confirmed independently of this auxiliary cookie.
    await postAction("signout", id, { callbackUrl: "/sign-in" }).catch(() => undefined);
}

