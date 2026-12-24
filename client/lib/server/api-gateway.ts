import "server-only";
import { uuid } from "../transition-id";
import { NextRequest, NextResponse } from "next/server";
import {
    applicationCookieName, clearApplicationCookie, frontendOrigin, noStoreHeaders,
    proxyHeaders, setApplicationCookie, trustedBackend,
} from "./application-session";

const routes: [RegExp, string[]][] = [
    [/^health$/, ["GET"]],
    [/^auth\/(login|register|logout|forgot-password|socket-ticket|outbox-key)$/, ["POST"]],
    [/^auth\/reset-password\/[\w-]+$/, ["POST"]],
    [/^users\/(search|profile|check-username|blocked)$/, ["GET"]],
    [/^users\/u\/[\w-]{1,64}$/, ["GET"]],
    [/^users\/username$/, ["PUT"]],
    [/^users\/(upload-profile|change-password|block|unblock)$/, ["POST"]],
    [/^users\/(profile|notifications|privacy)$/, ["PATCH"]],
    [/^users\/(profile|profile-pic)$/, ["DELETE"]],
    [/^conversations$/, ["GET", "POST"]],
    [/^conversations\/[\w-]+\/read$/i, ["PATCH"]],
    [/^conversations\/[\w-]+$/i, ["GET", "DELETE"]],
    [/^messages(\/outbox)?$/, ["POST"]],
    [/^messages\/[\w-]+(\/info)?$/i, ["GET"]],
    [/^messages\/[\w-]+\/(unsend|delete-for-me|edit)$/i, ["PATCH"]],
];

function failure(status: number, message: string, code?: string) {
    return NextResponse.json({ message, ...(code && { code }) }, { status, headers: noStoreHeaders });
}

export async function handleGateway(request: NextRequest, segments: string[]) {
    const path = segments.join("/");
    const method = request.method;
    const safe = method === "GET" || method === "HEAD";
    if (request.nextUrl.pathname !== `/api/gateway/${path}` ||
        segments.some(part => !/^[\w-]{1,256}$/.test(part))) return failure(404, "Route not found");
    const matches = routes.filter(([pattern]) => pattern.test(path));
    if (!matches.length) return failure(404, "Route not found");
    if (path === "health") {
        if (method !== "GET") return failure(405, "Method not allowed");
        const timeout = AbortSignal.timeout(5000);
        try {
            const response = await fetch(new URL("health", trustedBackend()), {
                cache: "no-store", credentials: "omit", redirect: "error",
                signal: AbortSignal.any([request.signal, timeout]),
            });
            if ([429, 503, 504].includes(response.status)) {
                const headers = new Headers(noStoreHeaders);
                const retryAfter = response.headers.get("retry-after");
                if (retryAfter) headers.set("Retry-After", retryAfter);
                return NextResponse.json({ message: "Backend service unavailable" }, { status: response.status, headers });
            }
            if (response.status !== 200 || (await response.json()).success !== true) {
                return failure(503, "Backend service unavailable");
            }
            return NextResponse.json({ reachable: true }, { headers: noStoreHeaders });
        } catch {
            return failure(timeout.aborted ? 504 : 503, "Backend service unavailable");
        }
    }
    if (!matches.some(([, methods]) => methods.includes(method === "HEAD" ? "GET" : method))) {
        return failure(405, "Method not allowed");
    }

    if (!safe) {
        const origin = request.headers.get("origin");
        try {
            if (origin !== frontendOrigin() || request.headers.get("X-ChatSpark-Request") !== "1") {
                return failure(403, "Request origin is not allowed", "CSRF_REJECTED");
            }
        } catch { return failure(503, "API gateway unavailable"); }
    }

    const timeout = AbortSignal.timeout(path === "users/upload-profile" ? 45_000 : 9_000);
    try {
        const target = new URL(path, trustedBackend());
        target.search = request.nextUrl.search;
        const headers = proxyHeaders(request.headers, request.cookies.get(applicationCookieName())?.value);
        const issuance = request.headers.get("X-ChatSpark-Expected-Issuance");
        if (issuance !== null) {
            if (!uuid(issuance)) return failure(400, "Invalid expected issuance");
            headers.set("X-ChatSpark-Expected-Issuance", issuance);
        }
        const expectedAccount = request.headers.get("X-ChatSpark-Expected-Account");
        if (expectedAccount !== null) {
            if (!/^[a-f0-9]{24}$/i.test(expectedAccount)) {
                return NextResponse.json({ message: "Invalid expected account", code: "EXPECTED_ACCOUNT_REQUIRED" },
                    { status: 400, headers: noStoreHeaders });
            }
            headers.set("X-ChatSpark-Expected-Account", expectedAccount);
        }
        const transition = request.headers.get("X-ChatSpark-Expected-Transition");
        if (path === "auth/outbox-key" || path === "messages/outbox") {
            if (!uuid(transition)) return failure(400, "Expected browser transition is required");
            headers.set("X-ChatSpark-Expected-Transition", transition);
        }
        const contentType = request.headers.get("content-type");
        if (!safe && contentType) headers.set("Content-Type", contentType);
        const options: RequestInit & { duplex?: "half" } = {
            method, headers, cache: "no-store", redirect: "error",
            signal: AbortSignal.any([timeout, request.signal]),
        };
        if (!safe && request.body) {
            options.body = request.body;
            options.duplex = "half";
        }
        const upstream = await fetch(target, options);
        if (upstream.headers.has("X-ChatSpark-Proxy-Rejected")) return failure(503, "API gateway unavailable");
        const responseHeaders = new Headers(noStoreHeaders);
        responseHeaders.set("X-ChatSpark-Upstream", "1");
        for (const [name, value] of upstream.headers) {
            if (name === "content-type" || name === "retry-after" ||
                name.startsWith("ratelimit") || name.startsWith("x-ratelimit-")) {
                responseHeaders.set(name, value);
            }
        }

        if (upstream.ok && (path === "auth/login" || path === "auth/register")) {
            const { user, token } = await upstream.json();
            const response = NextResponse.json({ user }, { status: upstream.status, headers: responseHeaders });
            setApplicationCookie(response, token);
            return response;
        }
        const response = new NextResponse(safe && method === "HEAD" ? null : upstream.body, {
            status: upstream.status, headers: responseHeaders,
        });
        if (upstream.ok && (path === "auth/logout" || (path === "users/profile" && method === "DELETE"))) {
            clearApplicationCookie(response);
        }
        return response;
    } catch {
        return failure(timeout.aborted ? 504 : 503, "Backend service unavailable");
    }
}
