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
});

