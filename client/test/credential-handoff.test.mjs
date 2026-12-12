import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Load the real TypeScript modules with the same root alias used by Next.js.
const sourceRoot = new URL("../", import.meta.url);
registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === "server-only") return nextResolve("data:text/javascript,export {}", context);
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
        Location: app + (name === "foreign" ? "/unapproved" : "/api/auth/complete"),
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
const { socketAuthentication } = await import("../lib/socket-authentication.ts");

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
        new NextRequest(app + "/api/auth/callback/google?state=fixture-state&fixture=" + name, { headers: { cookie: "chatspark-oauth-dev=" + binding.value } }),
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
    assert.equal((await (await probe()).json()).isOnboarded, false);
    backendResponse = Response.json({ issuance, transitionId, id: accountId, isOnboarded: true });
    assert.equal((await verifyApplicationIdentity()).accountId, accountId);
    backendResponse = Response.json({ code: "AUTH_MISSING" }, { status: 401 });
    assert.deepEqual(await verifyApplicationIdentity(), { kind: "unauthenticated" });
    backendResponse = new Response(null, { status: 503 });
    assert.equal((await probe()).status, 503);
});

test("each socket authentication callback fetches a fresh ticket", async t => {
    const { sessionStore } = await import("../lib/session.ts");
    sessionStore.setState({ status: "active", accountId, issuance, controller: new AbortController() });
    let count = 0;
    t.mock.method(api, "post", async url => {
        assert.equal(url, "/auth/socket-ticket");
        return { ticket: "fixture-" + ++count };
    });
    assert.deepEqual(await new Promise(resolve => socketAuthentication(resolve)), { ticket: "fixture-1" });
    assert.deepEqual(await new Promise(resolve => socketAuthentication(resolve)), { ticket: "fixture-2" });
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

test("a ticket response after logout cannot invoke Socket.IO authentication", async t => {
    const { sessionStore, terminateSession } = await import("../lib/session.ts");
    sessionStore.setState(sessionStore.getInitialState(), true);
    sessionStore.setState({ status: "active", accountId, issuance, controller: new AbortController() });
    let complete;
    t.mock.method(api, "post", () => new Promise(resolve => { complete = resolve; }));
    let delivered = false;
    socketAuthentication(() => { delivered = true; });
    terminateSession();
    complete({ ticket: "discarded-fixture" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(delivered, false);
});
