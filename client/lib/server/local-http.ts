import "server-only";

export function isLoopbackHttp(url: URL) {
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

export function localProductionHttp() {
    if (process.env.VERCEL === "1" || process.env.CHATSPARK_LOCAL_HTTP !== "1") return false;
    return [process.env.NEXTAUTH_URL, process.env.AUTH_BACKEND_URL].every(value => {
        try { return value !== undefined && isLoopbackHttp(new URL(value)); }
        catch { return false; }
    });
}
