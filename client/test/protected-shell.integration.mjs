// Requires a completed client production build.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import next from "next";

test("built protected HTML and prefetched RSC contain only the neutral shell", async t => {
    process.env.NODE_ENV = "production";
    process.env.AUTH_BACKEND_URL = "https://127.0.0.1:1/api";
    const app = next({ dev: false, hostname: "127.0.0.1" });
    await app.prepare();
    const handle = app.getRequestHandler();
    const server = createServer((req, res) => handle(req, res));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await app.close(); });
    const origin = "http://127.0.0.1:" + server.address().port;
    const cookie = "__Host-chatspark-session=fixture.eyJpZCI6IjEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNCJ9.signature";
    for (const path of ["/chat", "/profile", "/onboarding"]) {
        const html = await fetch(origin + path, { headers: { cookie }, redirect: "manual" });
        assert.equal(html.status, 200);
        assert.match(html.headers.get("cache-control"), /no-store/);
        const text = await html.text();
        assert.doesNotMatch(text, /Verifying session/);
        if (path === "/chat") assert.match(text, /data-session-shell/);
        assert.doesNotMatch(text, /123456789012345678901234|data-private-root|fixture\.eyJ|activeAccount/);
        const rsc = await fetch(origin + path, { headers: { cookie, RSC: "1", "Next-Router-Prefetch": "1" }, redirect: "manual" });
        assert.equal(rsc.status, 200);
        assert.match(rsc.headers.get("cache-control"), /no-store/);
        assert.match(rsc.headers.get("content-type"), /text\/x-component/);
        assert.doesNotMatch(await rsc.text(), /"accountId":|"isOnboarded":|"issuance":|123456789012345678901234|fixture\.eyJ/);
    }
    await t.test("Google and GitHub initialize bound redirects and reject mismatched callbacks", async () => {
        process.env.NEXTAUTH_URL = origin;
        process.env.AUTH_BACKEND_URL = "http://127.0.0.1:1/api";
        process.env.CHATSPARK_LOCAL_HTTP = "1";
        process.env.GOOGLE_ID = "fixture-google";
        process.env.GOOGLE_SECRET = "fixture-google-secret";
        process.env.GITHUB_ID = "fixture-github";
        process.env.GITHUB_SECRET = "fixture-github-secret";
        process.env.NEXTAUTH_SECRET = "fixture-nextauth-signing-secret";
        const cookies = response => response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
        for (const [provider, providerOrigin] of [["google", "https://accounts.google.com"], ["github", "https://github.com"]]) {
            const csrf = await fetch(origin + "/api/auth/csrf");
            const { csrfToken } = await csrf.json();
            const signIn = await fetch(origin + "/api/auth/signin/" + provider, {
                method: "POST", redirect: "error", headers: { cookie: cookies(csrf) },
                body: new URLSearchParams({ csrfToken, json: "true", callbackUrl: "/api/auth/complete", transitionId: crypto.randomUUID() }),
            });
            assert.equal(signIn.status, 200);
            const authorization = new URL((await signIn.json()).url);
            assert.equal(authorization.origin, providerOrigin);
            assert.ok(authorization.searchParams.get("state"));
            assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
            for (const name of ["next-auth.state", "next-auth.pkce.code_verifier", "__Host-chatspark-oauth"]) {
                assert.ok(signIn.headers.getSetCookie().some(value => value.startsWith(name + "=")));
            }
            const callback = await fetch(origin + "/api/auth/callback/" + provider + "?state=mismatch", {
                redirect: "manual", headers: { cookie: cookies(signIn) },
            });
            assert.equal(new URL(callback.headers.get("location"), origin).pathname, "/sign-in");
            assert.ok(!callback.headers.getSetCookie().some(value => value.startsWith("__Host-chatspark-session=")));
        }
    });

});

