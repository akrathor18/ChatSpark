import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import { setupBrowser } from "./session-fixture.mjs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Load the real TypeScript modules with the same root alias used by Next.js.
const sourceRoot = new URL("../", import.meta.url);
registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === "server-only") return nextResolve("data:text/javascript,export {}", context);
        if (specifier === "socket.io-client") return nextResolve(
            "data:text/javascript,export const io=(...args)=>globalThis.fixtureSocket(...args);", context);
        if (specifier === "next/server") return nextResolve("next/server.js", context);
        if (specifier === "next/headers") return nextResolve(
            "data:text/javascript,export const cookies=globalThis.fixtureCookies;export const headers=globalThis.fixtureHeaders;", context);
        if (specifier === "next/navigation") return nextResolve(
            "data:text/javascript,export const redirect=(path)=>{throw new Error(path)};", context);
        if (specifier.startsWith("next-auth/providers/")) return nextResolve("data:text/javascript,export default (options)=>options;", context);
        if (specifier === "next-auth") return nextResolve(
            "data:text/javascript,export default (options)=>globalThis.fixtureNextAuth(options);", context);
        const base = specifier.startsWith("@/") ? sourceRoot : context.parentURL;
        if (base?.toString().startsWith(sourceRoot.href) &&
            (specifier.startsWith("@/") || specifier.startsWith("."))) {
            const source = new URL(specifier.replace(/^@\//, "./"), base);
            const candidate = new URL(source.href + ".ts");
            if (existsSync(candidate)) return nextResolve(candidate.href, context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (!url.startsWith(sourceRoot.href) || !url.endsWith(".ts")) {
            return nextLoad(url, context);
        }
        const source = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
            fileName: fileURLToPath(url),
        }).outputText;
        return { format: "module", source, shortCircuit: true };
    },
});

const app = "https://app.example.test";
const backend = "https://backend.example.test";
const secret = "test-only-proxy-secret-long-enough";
const oauthSecret = "test-only-oauth-secret-long-enough";
Object.assign(process.env, {
    NEXTAUTH_SECRET: "fixture-only-state-binding", NODE_ENV: "test", NEXTAUTH_URL: app, AUTH_BACKEND_URL: backend + "/api",
    API_PROXY_SECRET: secret, OAUTH_EXCHANGE_SECRET: oauthSecret,
});
delete process.env.VERCEL;

const token = label => `fixture.${Buffer.from(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + 60, label,
})).toString("base64url")}.signature`;
const issuance = crypto.randomUUID();
const transitionId = crypto.randomUUID();
const accountId = "123456789012345678901234";
let identityCookie;
globalThis.fixtureCookies = async () => ({ get: () => identityCookie && ({ value: identityCookie }) });
globalThis.fixtureHeaders = async () => new Headers();
globalThis.fixtureNextAuth = options => async request => {
    if (request.nextUrl.pathname.startsWith("/api/auth/signin/")) {
        return Response.json({ url: "https://accounts.google.com/o/oauth2/v2/auth?state=fixture-state" });
    }
    const name = request.nextUrl.searchParams.get("fixture");
    const provider = "google";
    const account = { provider, providerAccountId: name };
    const user = { name, email: `${name}@example.test` };
    const profile = { sub: name, email: user.email, email_verified: name !== "denied" };
    const allowed = await options.callbacks.signIn({ user, account, profile });
    if (allowed !== true) return Response.redirect(app + allowed);
    const claims = await options.callbacks.jwt({ token: { backendToken: "legacy" }, account, user });
    assert.ok(!Object.hasOwn(claims, "backendToken"));
    return new Response(null, { status: 302, headers: {
        Location: name === "foreign" ? app + "/unapproved" : new URL(
            request.nextUrl.searchParams.get("callbackUrl") ?? request.cookies.get("next-auth.callback-url")?.value ?? "/", app,
        ).href,
        "Set-Cookie": "next-auth.session-token=fixture; HttpOnly; Path=/",
    } });
};

const { NextRequest, NextResponse } = await import("next/server");
const { handleGateway } = await import("../lib/server/api-gateway.ts");
const { applicationCookieName, setApplicationCookie } = await import("../lib/server/application-session.ts");
const { GET: verifyRoute } = await import("../app/api/auth/identity/route.ts");
const { verifyApplicationIdentity } = await import("../lib/server/application-identity.ts");
const { GET: oauthCallback } = await import("../app/api/auth/[...nextauth]/route.ts");
const { default: api } = await import("../api/axios.ts");
const { requestSocketTicket } = await import("../lib/socket-authentication.ts");

function request(path, method = "GET", extra = {}) {
    return new NextRequest(app + "/api/gateway/" + path, {
        method,
        ...extra,
        headers: {
            ...(method !== "GET" && method !== "HEAD" && { origin: app, "X-ChatSpark-Request": "1" }),
            ...extra.headers,
        },
    });
}

test("credential responses remove JWT JSON and set an expiring HttpOnly cookie", async t => {
    const jwt = token("login");
    const fetchMock = t.mock.method(globalThis, "fetch", async (_url, options) => {
        assert.equal(options.headers.get("X-ChatSpark-Proxy"), secret);
        assert.equal(options.headers.get("Authorization"), null);
        assert.equal(options.headers.get("Cookie"), null);
        assert.equal(options.redirect, "error");
        assert.equal(options.cache, "no-store");
        return Response.json({ user: { _id: accountId }, token: jwt }, { status: 201 });
    });
    const res = await handleGateway(request("auth/register", "POST", { headers: {
        Cookie: "untrusted=example; token=legacy",
        Authorization: "Bearer browser",
        "X-ChatSpark-Proxy": "fake",
        "X-ChatSpark-Client-IP": "203.0.113.9",
    } }), ["auth", "register"]);
    assert.equal(res.status, 201);
    assert.deepEqual(await res.json(), { user: { _id: accountId } });
    assert.match(res.headers.get("set-cookie"), /chatspark-session-dev=.*HttpOnly/i);
    assert.match(res.headers.get("set-cookie"), /SameSite=lax/i);
    assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal(fetchMock.mock.callCount(), 1);

    process.env.NODE_ENV = "production";
    t.after(() => { process.env.NODE_ENV = "test"; });
    const prod = new NextResponse();
    setApplicationCookie(prod, jwt);
    const cookie = prod.cookies.get("__Host-chatspark-session");
    assert.equal(cookie.httpOnly, true);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.sameSite, "lax");
    assert.equal(cookie.path, "/");
    assert.equal(cookie.domain, undefined);
    assert.ok(cookie.maxAge > 0 && cookie.maxAge <= 60);
    assert.throws(() => setApplicationCookie(prod, "expired.e30.fixture"));
});

test("production login permits only explicit local HTTP and still checks the request origin", async t => {
    const localApp = "http://localhost:3000";
    const localBackend = "http://127.0.0.1:5000/api";
    const names = ["NODE_ENV", "NEXTAUTH_URL", "AUTH_BACKEND_URL", "CHATSPARK_LOCAL_HTTP", "VERCEL"];
    const previous = names.map(name => [name, process.env[name]]);
    t.after(() => {
        for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });
    Object.assign(process.env, { NODE_ENV: "production", NEXTAUTH_URL: localApp, AUTH_BACKEND_URL: localBackend });
    delete process.env.CHATSPARK_LOCAL_HTTP;
    const login = (origin = localApp) => handleGateway(new NextRequest(localApp + "/api/gateway/auth/login", {
        method: "POST", headers: { origin, "X-ChatSpark-Request": "1" },
    }), ["auth", "login"]);
    const called = t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(url.href, localBackend + "/auth/login");
        assert.equal(options.headers.get("X-ChatSpark-Client-IP"), "127.0.0.1");
        assert.equal(options.headers.get("X-ChatSpark-Origin"), localApp);
        return Response.json({ user: { _id: accountId }, token: token("local-login") });
    });
    assert.equal((await login()).status, 503);
    process.env.CHATSPARK_LOCAL_HTTP = "1";
    process.env.VERCEL = "1";
    assert.equal((await login()).status, 503);
    delete process.env.VERCEL;
    process.env.AUTH_BACKEND_URL = "http://remote.example.test/api";
    assert.equal((await login()).status, 503);
    process.env.AUTH_BACKEND_URL = localBackend;
    process.env.NEXTAUTH_URL = "http://remote.example.test";
    assert.equal((await login(process.env.NEXTAUTH_URL)).status, 503);
    process.env.NEXTAUTH_URL = localApp;
    assert.equal((await login("http://foreign.example.test")).status, 403);
    assert.equal(called.mock.callCount(), 0);
    const result = await login();
    assert.equal(result.status, 200);
    assert.match(result.headers.get("set-cookie"), /__Host-chatspark-session=.*Secure/i);
    assert.equal(called.mock.callCount(), 1);
});

test("the gateway rejects wrong methods, paths and CSRF before making any upstream request", async t => {
    const called = t.mock.method(globalThis, "fetch", async () => assert.fail("unexpected upstream fetch"));
    const cases = [
        [request("auth/login"), ["auth", "login"], 405],
        [request("auth/oauth", "POST"), ["auth", "oauth"], 404],
        [request("users/me"), ["users", "..", "me"], 404],
        [request("users/%2fme"), ["users", "/me"], 404],
        [request("auth/logout", "POST", { headers: { origin: "" } }), ["auth", "logout"], 403],
        [request("auth/login", "POST", { headers: { origin: "https://foreign.example.test" } }), ["auth", "login"], 403],
        [request("auth/socket-ticket", "POST", { headers: { "X-ChatSpark-Request": "" } }), ["auth", "socket-ticket"], 403],
    ];
    for (const [req, segments, status] of cases) assert.equal((await handleGateway(req, segments)).status, status);
    assert.equal(called.mock.callCount(), 0);
});

test("outbox gateway routes require and forward the exact browser transition without caching", async t => {
    const jwt = token("session");
    const headers = { Cookie: `${applicationCookieName()}=${jwt}` };
    const called = t.mock.method(globalThis, "fetch", async (_url, options) => {
        assert.equal(options.cache, "no-store");
        assert.equal(options.headers.get("X-ChatSpark-Expected-Transition"), transitionId);
        return Response.json({ accepted: true });
    });
    for (const path of ["auth/outbox-key", "messages/outbox"]) {
        const before = called.mock.callCount();
        const missing = await handleGateway(request(path, "POST", { headers }), path.split("/"));
        assert.equal(missing.status, 400);
        assert.equal(called.mock.callCount(), before);
        const authorized = await handleGateway(request(path, "POST", { headers: {
            ...headers, "X-ChatSpark-Expected-Transition": transitionId,
        } }), path.split("/"));
        assert.equal(authorized.status, 200);
    }
    assert.equal(called.mock.callCount(), 2);
});

test("gateway preserves query, ApiError metadata, and clears only confirmed logout or deletion", async t => {
    const jwt = token("session");
    let unavailable = false;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const target = new URL(url);
        if (target.pathname === "/api/messages/fixture") {
            assert.equal(target.searchParams.get("before"), "a b");
            assert.equal(options.headers.get("Cookie"), `token=${jwt}`);
            return Response.json({ message: "Slow down" }, { status: 429, headers: {
                "Retry-After": "9", "RateLimit-Limit": "5", "Set-Cookie": "upstream=private",
            } });
        }
        if (unavailable) throw new Error("fixture network failure");
        return Response.json({ success: true });
    });
    const headers = { Cookie: `${applicationCookieName()}=${jwt}; ignored=fixture` };
    const rateLimit = await handleGateway(request("messages/fixture?before=a%20b", "GET", { headers }), ["messages", "fixture"]);
    assert.equal(rateLimit.status, 429);
    assert.equal(rateLimit.headers.get("retry-after"), "9");
    assert.equal(rateLimit.headers.get("ratelimit-limit"), "5");
    assert.equal(rateLimit.headers.get("set-cookie"), null);
    assert.deepEqual(await rateLimit.json(), { message: "Slow down" });

    for (const [path, method] of [["auth/logout", "POST"], ["users/profile", "DELETE"]]) {
        const res = await handleGateway(request(path, method, { headers }), path.split("/"));
        assert.equal(res.cookies.get(applicationCookieName()).maxAge, 0);
    }
    unavailable = true;
    const failed = await handleGateway(request("auth/logout", "POST", { headers }), ["auth", "logout"]);
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get("set-cookie"), null);
});

test("OAuth callback credentials are request-local and issued only on the fixed success return", async t => {
    t.mock.method(console, "warn", () => {});
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(String(url), backend + "/api/auth/oauth");
        assert.equal(options.headers["X-OAuth-Exchange-Secret"], oauthSecret);
        const { providerAccountId } = JSON.parse(options.body);
        await new Promise(resolve => setTimeout(resolve, providerAccountId === "first" ? 15 : 1));
        return Response.json({ token: token(providerAccountId) });
    });
    const start = await oauthCallback(new NextRequest(app + "/api/auth/signin/google", {
        method: "POST", body: new URLSearchParams({ transitionId, callbackUrl: "/api/auth/complete" }),
    }), { params: Promise.resolve({ nextauth: ["signin", "google"] }) });
    const binding = start.cookies.get("chatspark-oauth-dev");
    assert.equal(binding.httpOnly, true);
    const replay = await oauthCallback(new NextRequest(app + "/api/auth/callback/google?state=unrelated", {
        headers: { cookie: "chatspark-oauth-dev=" + binding.value },
    }), { params: Promise.resolve({ nextauth: ["callback", "google"] }) });
    assert.equal(replay.cookies.get(applicationCookieName()), undefined);
    const call = name => oauthCallback(
        new NextRequest(app + "/api/auth/callback/google?state=fixture-state&callbackUrl=/&fixture=" + name, {
            headers: { cookie: "chatspark-oauth-dev=" + binding.value + "; next-auth.callback-url=" + app + "/sign-in" },
        }),
        { params: Promise.resolve({ nextauth: ["callback", "google"] }) },
    );
    const responses = await Promise.all([call("first"), call("second"), call("denied"), call("foreign")]);
    for (const [index, name] of ["first", "second"].entries()) {
        const response = responses[index];
        const jwt = response.cookies.get(applicationCookieName()).value;
        assert.equal(JSON.parse(Buffer.from(jwt.split(".")[1], "base64url")).label, name);
        assert.equal(response.headers.get("location"), app + "/api/auth/complete?attempt=" + transitionId);
        assert.match(response.headers.get("set-cookie"), /next-auth.session-token/);
        assert.equal(response.cookies.get("chatspark-oauth-dev").maxAge, 0);
    }
    for (const response of responses.slice(2)) {
        assert.ok(!response.headers.get("set-cookie")?.includes(applicationCookieName()));
    }
});

test("protected verification distinguishes onboarding, invalid sessions and outages", async t => {
    const probe = () => verifyRoute(new Request(app + "/api/auth/identity", { headers: { "X-ChatSpark-Request": "1" } }));
    assert.equal((await verifyRoute(new Request(app + "/api/auth/identity"))).status, 403);
    let backendResponse;
    t.mock.method(globalThis, "fetch", async () => backendResponse);
    identityCookie = undefined;
    assert.equal((await probe()).status, 401);
    identityCookie = token("verified");
    backendResponse = Response.json({ issuance, transitionId, id: accountId, isOnboarded: false });
    const verified = await (await probe()).json();
    assert.equal(verified.isOnboarded, false);
    assert.ok(verified.expiresAt > Date.now());
    assert.equal("token" in verified, false);
    backendResponse = Response.json({ issuance, transitionId, id: accountId, isOnboarded: true });
    assert.equal((await verifyApplicationIdentity()).accountId, accountId);
    backendResponse = Response.json({ code: "AUTH_MISSING" }, { status: 401 });
    assert.deepEqual(await verifyApplicationIdentity(), { kind: "unauthenticated" });
    backendResponse = new Response(null, { status: 503 });
    assert.equal((await probe()).status, 503);
});

test("each socket attempt fetches a fresh ticket and preserves structured issuance failures", async t => {
    const { captureSession, sessionStore } = await import("../lib/session.ts");
    sessionStore.setState({ status: "active", accountId, issuance, controller: new AbortController() });
    let count = 0;
    const post = t.mock.method(api, "post", async url => {
        assert.equal(url, "/auth/socket-ticket");
        return { ticket: "fixture-" + ++count };
    });
    const scope = captureSession();
    assert.equal(await requestSocketTicket(scope, scope.signal), "fixture-1");
    assert.equal(await requestSocketTicket(scope, scope.signal), "fixture-2");
    const limited = Object.assign(new Error("Rate limited"), { status: 429, retryAfterMs: 60_000 });
    post.mock.mockImplementation(async () => { throw limited; });
    await assert.rejects(requestSocketTicket(scope, scope.signal), error => error === limited);
});

test("multipart bodies stream to Render with the original boundary and 5 MiB file intact", async t => {
    const form = new FormData();
    form.append("profile", new Blob([new Uint8Array(5 * 1024 * 1024)], { type: "image/png" }), "avatar.png");
    t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(String(url), backend + "/api/users/upload-profile");
        assert.match(options.headers.get("content-type"), /^multipart\/form-data; boundary=/);
        assert.equal(options.duplex, "half");
        const multipart = await new Response(options.body, { headers: options.headers }).formData();
        assert.equal(multipart.get("profile").size, 5 * 1024 * 1024);
        return Response.json({ success: true });
    });
    const response = await handleGateway(request("users/upload-profile", "POST", { body: form }),
        ["users", "upload-profile"]);
    assert.equal(response.status, 200);
});

test("the gateway uses the Vercel ingress address and fails closed when it is missing", async t => {
    process.env.VERCEL = "1";
    t.after(() => { delete process.env.VERCEL; });
    const observed = [];
    t.mock.method(globalThis, "fetch", async (_url, options) => {
        observed.push(options.headers.get("X-ChatSpark-Client-IP"));
        assert.equal(options.headers.get("X-Forwarded-For"), null);
        return Response.json({ user: { _id: accountId }, token: token("ip") });
    });
    for (const ip of ["192.0.2.1", "2001:db8::10"]) {
        const req = request("auth/login", "POST", { headers: {
            "x-vercel-forwarded-for": ip,
            "x-forwarded-for": "203.0.113.9",
            "x-chatspark-client-ip": "198.51.100.5",
        } });
        assert.equal((await handleGateway(req, ["auth", "login"])).status, 200);
    }
    const noIp = await handleGateway(request("auth/login", "POST"), ["auth", "login"]);
    assert.equal(noIp.status, 503);
    assert.deepEqual(observed, ["192.0.2.1", "2001:db8::10"]);
});

test("a ticket response after logout cannot authorize a connection", async t => {
    const { captureSession, sessionStore, terminateSession } = await import("../lib/session.ts");
    sessionStore.setState(sessionStore.getInitialState(), true);
    sessionStore.setState({ status: "active", accountId, issuance, controller: new AbortController() });
    let complete;
    t.mock.method(api, "post", () => new Promise(resolve => { complete = resolve; }));
    const scope = captureSession();
    const pending = requestSocketTicket(scope, scope.signal);
    terminateSession();
    complete({ ticket: "discarded-fixture" });
    await assert.rejects(pending, error => error.kind === "cancelled");
});
test("health only probes the trusted Render route and forwards no private identity", async t => {
    let result = Response.json({ success: true });
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
        assert.equal(String(url), backend + "/api/health");
        assert.equal(options.credentials, "omit");
        assert.equal(options.cache, "no-store");
        assert.equal(options.headers, undefined);
        assert.ok(options.signal instanceof AbortSignal);
        return result;
    });
    const probe = () => handleGateway(request("health?ignored=1", "GET", { headers: {
        Cookie: "chatspark-session-dev=fixture",
        "X-ChatSpark-Expected-Issuance": "fixture",
        "X-ChatSpark-Expected-Account": accountId,
    } }), ["health"]);
    const response = await probe();
    assert.deepEqual(await response.json(), { reachable: true });
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.has("set-cookie"), false);
    result = Response.json({ success: false });
    assert.equal((await probe()).status, 503);
    result = new Response(null, { status: 429, headers: { "Retry-After": "70" } });
    assert.equal((await probe()).headers.get("Retry-After"), "70");
    assert.equal((await handleGateway(request("health", "POST"), ["health"])).status, 405);
    assert.equal(fetch.mock.callCount(), 3);
});

test("HTTP evidence stays independent from socket state and ignores stale generations", async () => {
    const { connectivityStore, observeApiResponse } = await import("../lib/connectivity.ts");
    const { captureSession, sessionStore, terminateSession } = await import("../lib/session.ts");
    sessionStore.setState({ status: "active", accountId, issuance, controller: new AbortController() });
    const scope = captureSession();
    connectivityStore.setState({ socket: "disconnected" });
    observeApiResponse(scope, 20, 403, true);
    assert.equal(connectivityStore.getState().http, "reachable");
    assert.equal(connectivityStore.getState().socket, "disconnected");
    connectivityStore.setState({ socket: "connected" });
    observeApiResponse(scope, 21, 504, false);
    observeApiResponse(scope, 20, 200, true);
    assert.equal(connectivityStore.getState().gateway, "reachable");
    assert.equal(connectivityStore.getState().http, "unavailable");
    assert.equal(connectivityStore.getState().socket, "connected");
    terminateSession();
    observeApiResponse(scope, 22, 200, true);
    assert.equal(connectivityStore.getState().http, "unknown");
});

test("health deadlines are bounded and owner abort does not publish failure", async t => {
    const { connectivityStore, probeBackend } = await import("../lib/connectivity.ts");
    const { captureSession, sessionStore, terminateSession } = await import("../lib/session.ts");
    sessionStore.setState({ status: "active", accountId, issuance, controller: new AbortController() });
    t.after(() => terminateSession());
    const scope = captureSession();
    const deadlines = [];
    const timeout = new AbortController();
    t.mock.method(AbortSignal, "timeout", milliseconds => {
        deadlines.push(milliseconds);
        return timeout.signal;
    });
    t.mock.method(globalThis, "fetch", (_url, { signal }) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const owner = new AbortController();
    const cancelled = probeBackend(scope, owner.signal);
    owner.abort();
    assert.equal((await cancelled).reachable, false);
    assert.equal(connectivityStore.getState().httpObservedAt, 0);
    const upstream = handleGateway(request("health"), ["health"]);
    timeout.abort();
    assert.equal((await upstream).status, 504);
    assert.deepEqual(deadlines, [8000, 5000]);
});

test("retry coalesces wakes, honors Retry-After, and cancels the running attempt", async t => {
    const { createReconnectScheduler, retryDelay } = await import("../lib/reconnect.ts");
    assert.equal(retryDelay(1, 0), 750);
    assert.equal(retryDelay(1, 1), 1250);
    assert.equal(retryDelay(20, 1), 30_000);
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const controller = new AbortController();
    let attempts = 0;
    let signal;
    let online = true;
    const scheduler = createReconnectScheduler({
        signal: controller.signal, eligible: () => online, waiting() {}, exhausted: () => assert.fail("Unexpected exhaustion"),
        async attempt(current) {
            signal = current;
            if (++attempts === 1) throw Error("rate limited");
            await new Promise(resolve => current.addEventListener("abort", resolve, { once: true }));
        },
        failed: () => ({ retry: true, retryAfterMs: 65_000 }),
    });
    scheduler.wake();
    scheduler.wake();
    await flush();
    assert.equal(attempts, 1);
    online = false;
    scheduler.pause();
    t.mock.timers.tick(64_999);
    online = true;
    scheduler.wake();
    scheduler.wake();
    assert.equal(attempts, 1);
    t.mock.timers.tick(1);
    assert.equal(attempts, 2);
    controller.abort();
    assert.equal(signal.aborted, true);
    await flush();
    t.mock.timers.tick(120_000);
    assert.equal(attempts, 2);
});

test("socket owner coalesces startup, drops buffered writes and honors disconnect and durable denial", async t => {
    const { startSocket, getSocket, emitSocket } = await import("../lib/socket.ts");
    const { connectivityStore } = await import("../lib/connectivity.ts");
    const { captureSession, sessionStore, terminateSession } = await import("../lib/session.ts");
    const { publishDenial } = await import("../lib/transition-record.ts");
    setupBrowser(transitionId);
    let online = false;
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
    t.after(() => { delete navigator.onLine; terminateSession(); });
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    t.mock.method(Math, "random", () => 0.5);
    const flush = () => new Promise(resolve => setImmediate(resolve));
    sessionStore.setState({ status: "active", accountId, issuance, verifiedTransition: transitionId, controller: new AbortController() });
    const post = t.mock.method(api, "post", async () => ({ ticket: "fresh-" + ++issued }));
    let issued = 0;
    let sockets = 0;
    const tickets = [];
    const sent = [];
    let race = false;
    let rejectTicket = false;
    globalThis.fixtureSocket = (url, options) => {
        assert.equal(url, "https://backend.example.test");
        sockets++;
        assert.equal(options.reconnection, false);
        const socket = Object.assign(new EventEmitter(), {
            connected: false, auth: {}, receiveBuffer: [], sendBuffer: [],
            connect() {
                tickets.push(this.auth.ticket);
                this.connected = !rejectTicket;
                queueMicrotask(() => {
                    if (this.connected) EventEmitter.prototype.emit.call(this, "connect");
                    else EventEmitter.prototype.emit.call(this, "connect_error",
                        Object.assign(new Error("Unauthorized"), { data: { code: "TICKET_REJECTED" } }));
                });
            },
            disconnect() {
                if (!this.connected) return;
                this.connected = false;
                EventEmitter.prototype.emit.call(this, "disconnect", "io server disconnect");
            },
            timeout(ms) {
                assert.equal(ms, 3000);
                return { emitWithAck: async event => {
                    sent.push(event);
                    return event === "get_online_users" ? { ok: true, users: [] } : { ok: true };
                } };
            },
            emit(event, ...args) {
                if (race || !this.connected) this.sendBuffer.push([event, ...args]);
                else sent.push(event);
            },
        });
        return socket;
    };
    const scope = captureSession();
    const socket = getSocket(scope, "https://backend.example.test");
    startSocket(socket);
    startSocket(getSocket(scope));
    assert.equal(post.mock.callCount(), 0);
    online = true;
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
    await flush();
    assert.equal(sockets, 1);
    assert.deepEqual(tickets, ["fresh-1"]);
    const epoch = connectivityStore.getState().connectionEpoch;
    EventEmitter.prototype.emit.call(socket, "connect");
    assert.equal(connectivityStore.getState().connectionEpoch, epoch);
    const payload = { conversationId: accountId, content: "fixture", tempId: "fixture" };
    race = true;
    assert.equal(emitSocket(socket, scope, "send_message", payload), false);
    race = false;
    assert.deepEqual(socket.sendBuffer, []);
    socket.disconnect();
    assert.equal(emitSocket(socket, scope, "send_message", payload), false);
    let reachable = true;
    t.mock.method(globalThis, "fetch", async () => Response.json({ reachable }, { status: reachable ? 200 : 503 }));
    rejectTicket = true;
    t.mock.timers.tick(1000);
    await flush();
    assert.deepEqual(tickets, ["fresh-1", "fresh-2"]);
    rejectTicket = false;
    t.mock.timers.tick(2000);
    await flush();
    assert.deepEqual(tickets, ["fresh-1", "fresh-2", "fresh-3"]);
    assert.deepEqual(sent, ["register_user", "get_online_users", "register_user", "get_online_users"]);
    socket.disconnect();
    reachable = false;
    connectivityStore.setState({ http: "unknown" });
    t.mock.timers.tick(4000);
    await flush();
    assert.equal(issued, 3, "An unavailable backend probe must not spend another ticket");
    reachable = true;
    t.mock.timers.tick(8000);
    await flush();
    assert.deepEqual(tickets, ["fresh-1", "fresh-2", "fresh-3", "fresh-4"]);
    socket.disconnect();
    publishDenial(crypto.randomUUID(), transitionId);
    t.mock.timers.tick(120_000);
    window.dispatchEvent(new Event("online"));
    await flush();
    assert.equal(issued, 4);
});

test("retry exhausts transient connection failures until explicitly restarted", async t => {
    const { createReconnectScheduler } = await import("../lib/reconnect.ts");
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    t.mock.method(Math, "random", () => 0.5);
    const controller = new AbortController();
    t.after(() => controller.abort());
    let attempts = 0;
    let exhausted = 0;
    let online = true;
    const scheduler = createReconnectScheduler({
        signal: controller.signal, eligible: () => online, waiting() {},
        async attempt() { if (++attempts <= 5) throw Error("Backend unavailable"); },
        failed: () => ({ retry: true }), exhausted: () => { exhausted++; },
    });
    scheduler.wake();
    for (const delay of [1000, 2000, 4000, 8000]) {
        await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.tick(delay);
    }
    await new Promise(resolve => setImmediate(resolve));
    scheduler.wake();
    t.mock.timers.tick(120_000);
    assert.equal(attempts, 5);
    assert.equal(exhausted, 1);
    scheduler.retry();
    scheduler.retry();
    assert.equal(attempts, 6);
    for (let cycle = 0; cycle < 6; cycle++) {
        await new Promise(resolve => setImmediate(resolve));
        online = false;
        scheduler.disconnected();
        scheduler.wake();
        assert.equal(attempts, 6 + cycle);
        online = true;
        scheduler.wake();
    }
    assert.equal(attempts, 12);
    assert.equal(exhausted, 1);
});
