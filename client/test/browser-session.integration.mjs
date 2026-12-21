// Run explicitly with CHROME_PATH pointing to an installed Chromium executable.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import ts from "typescript";

async function browser(profile) {
    const child = spawn(process.env.CHROME_PATH, ["--headless=new", "--disable-gpu", "--no-first-run",
        "--disable-background-networking", "--disable-sync", "--remote-debugging-pipe", "--user-data-dir=" + profile],
    { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    const closed = once(child, "exit");
    const pending = new Map();
    let seq = 0;
    let buffer = "";
    child.stdio[4].setEncoding("utf8").on("data", chunk => {
        buffer += chunk;
        let pos;
        while ((pos = buffer.indexOf("\0")) >= 0) {
            const event = JSON.parse(buffer.slice(0, pos));
            buffer = buffer.slice(pos + 1);
            const cb = pending.get(event.id);
            if (cb) {
                pending.delete(event.id);
                if (event.error) cb.reject(Error(event.error.message));
                else cb.resolve(event.result);
            }
        }
    });
    function call(method, params = {}, sessionId) {
        const id = ++seq;
        const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
        child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
        return result;
    }
    void closed.then(() => {
        for (const cb of pending.values()) cb.reject(Error("Browser closed"));
        pending.clear();
    });
    return {
        async tab(url, { init, cookie, ready = "Boolean(window.session)" } = {}) {
            const { targetId } = await call("Target.createTarget", { url: init ? "about:blank" : url, newWindow: true });
            const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
            if (init) {
                await call("Page.enable", {}, sessionId);
                await call("Page.addScriptToEvaluateOnNewDocument", { source: init }, sessionId);
                if (cookie) {
                    const result = await call("Network.setCookie", { url, path: "/", secure: true, httpOnly: true, ...cookie }, sessionId);
                    assert.equal(result.success, true);
                }
                await call("Page.navigate", { url }, sessionId);
            }
            const evaluate = async expression => {
                const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
                if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
                return result.result.value;
            };
            try {
                await until(() => evaluate(ready), init ? 300 : 100);
            } catch (error) {
                if (!init) throw error;
                const view = await evaluate("({ path: location.pathname, text: document.body?.innerText.slice(0, 160) })");
                throw Error(`Browser fixture did not initialize: ${JSON.stringify(view)}`, { cause: error });
            }
            evaluate.offline = async offline => {
                await call("Network.enable", {}, sessionId);
                await call("Network.emulateNetworkConditions", {
                    offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
                }, sessionId);
                // Some Chromium versions exempt loopback traffic from network emulation.
                await call("Network.setBlockedURLs", { urls: offline ? ["*/logout"] : [] }, sessionId);
            };
            evaluate.reload = async () => {
                await evaluate("window.session = null; true");
                await call("Page.reload", {}, sessionId);
                await until(() => evaluate("Boolean(window.session)"));
            };
            return evaluate;
        },
        async close() {
            if (child.exitCode === null) await call("Browser.close");
            await closed;
        },
    };
}

async function until(check, attempts = 100, label = "Browser condition") {
    for (let n = 0; n < attempts; n++) {
        if (await check()) return;
        await delay(75);
    }
    assert.fail(label + " did not become true");
}

test("Chromium tabs fence offline logout, refresh and retained-profile restart", { timeout: 90000 }, async t => {
    const profile = await mkdtemp(join(tmpdir(), "chatspark-test-profile-"));
    let identity;
    let reads = 0;
    let logouts = 0;
    const accountId = "123456789012345678901234";
    let issuedAccount = accountId;
    const files = new Map();
    for (const name of ["browser-session", "transition-id", "transition-record", "session"]) {
        const source = await readFile(new URL("../lib/" + name + ".ts", import.meta.url), "utf8");
        files.set("/" + name, ts.transpileModule(source, { compilerOptions: {
            target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
        } }).outputText.replace('"zustand/vanilla"', '"/zustand"'));
    }
    files.set("/zustand", await readFile(new URL("../node_modules/zustand/esm/vanilla.mjs", import.meta.url), "utf8"));
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        if (files.has(req.url)) {
            res.setHeader("Content-Type", "text/javascript");
            res.end(files.get(req.url));
        } else if (req.url === "/api/auth/identity") {
            reads++;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(identity));
        } else if (req.url === "/logout") {
            logouts++;
            res.end();
        } else if (req.url.startsWith("/issue/")) {
            identity = { accountId: issuedAccount, transitionId: req.url.slice(7), issuance: crypto.randomUUID(), isOnboarded: true };
            res.end();
        } else {
            res.setHeader("Content-Type", "text/html");
            res.end(`<script type="module">
                import * as adapter from '/browser-session';
                import { sessionStore } from '/session';
                if (location.search) window.BroadcastChannel = undefined;
                window.sessionModule = await import("/session");
                window.adapter = adapter;
                window.session = sessionStore;
                adapter.mountCoordination();
            </script>`);
        }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = "http://127.0.0.1:" + server.address().port;
    let chrome = await browser(profile);
    t.after(async () => {
        await chrome.close();
        if (dirname(resolve(profile)) === resolve(tmpdir())) await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    });
    const first = await chrome.tab(origin);
    const peer = await chrome.tab(origin + "/?storage-only");
    assert.equal(reads, 0);
    assert.equal(await first(`adapter.credentialOperation("login", async id => {
        await fetch("/issue/" + id); return { user: { _id: "${accountId}" } };
    })`), true);
    await first("adapter.reconcile()");
    await until(() => peer('session.getState().status === "active"'));
    assert.equal(await first('session.getState().status'), "active");
    await peer("window.oldSignal = session.getState().controller.signal; true");
    await first.offline(true);
    assert.equal(await first('adapter.credentialOperation("logout", () => fetch("/logout", { method: "POST" }))'), false);
    await first.offline(false);
    await until(() => peer('oldSignal.aborted && session.getState().status === "locked"'));
    const afterLogout = reads;
    await first("window.dispatchEvent(new Event('online')); true");
    await first.reload();
    assert.equal(await first("session.getState().status"), "locked");
    assert.equal(logouts, 0);
    await chrome.close();
    chrome = await browser(profile);
    const reopened = await chrome.tab(origin);
    assert.equal(await reopened("session.getState().status"), "locked");
    assert.equal(reads, afterLogout);
    const observer = await chrome.tab(origin);
    const explicitLogin = () => reopened(`adapter.credentialOperation("login", async id => {
        await fetch("/issue/" + id); return { user: { _id: "${issuedAccount}" } };
    })`);
    assert.equal(await explicitLogin(), true);
    await reopened("adapter.reconcile()");
    await until(() => observer('session.getState().status === "active"'));
    const firstIssuance = await observer("session.getState().issuance");
    assert.equal(await explicitLogin(), true);
    await until(() => observer(`session.getState().status === "active" && session.getState().issuance !== "${firstIssuance}"`));
    issuedAccount = "123456789012345678901235";
    assert.equal(await explicitLogin(), true);
    await reopened("adapter.reconcile()");
    await until(() => observer(`session.getState().accountId === "${issuedAccount}"`));
    await observer("window.disposals = 0; sessionModule.setSocketDisposer(() => window.disposals++); true");
    assert.equal(await reopened('adapter.credentialOperation("delete", async () => true)'), true);
    await until(() => observer('session.getState().status === "locked" && disposals === 1'));
    assert.equal(logouts, 0);
});


test("Chromium keeps a visible message anchored while older history and a live message arrive", {
    timeout: 360000,
    skip: process.env.CHATSPARK_HISTORY_BROWSER !== "1",
}, async t => {
    const { default: next } = await import("next");
    const requireServer = createRequire(new URL("../../server/package.json", import.meta.url));
    const { Server: SocketServer } = requireServer("socket.io");
    const profile = await mkdtemp(join(tmpdir(), "chatspark-test-profile-"));
    const app = next({ dev: false, hostname: "127.0.0.1" });
    await app.prepare();
    const handle = app.getRequestHandler();
    const transitionId = crypto.randomUUID();
    const accountId = "123456789012345678901234";
    const conversationId = "234567890123456789012345";
    const peerId = "345678901234567890123456";
    const identity = { accountId, transitionId, issuance: crypto.randomUUID(), isOnboarded: true };
    const createdAt = "2026-12-14T09:15:30.123Z";
    const row = n => ({ _id: n.toString(16).padStart(24, "0"), senderId: peerId, conversationId,
        createdAt, replyTo: n === 100 ? { _id: (99).toString(16).padStart(24, "0"),
            content: "history message 99", isUnsent: false } : null, status: "sent", content: "history message " + n });
    const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => row(from + i));
    let releaseOlder;
    let socket;
    const server = createServer((req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        const pathname = url.pathname.replace(/\/$/, "");
        const send = data => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(data)); };
        if (pathname === "/api/auth/identity") return send(identity);
        if (pathname === "/api/gateway/users/profile") return send({ _id: accountId, name: "Viewer" });
        if (pathname === "/api/gateway/conversations") return send({ data: [{
            conversationId, user: { _id: peerId, name: "History peer", username: "peer" }, lastMessage: "opening",
        }] });
        if (pathname === "/api/gateway/auth/socket-ticket") return send({ ticket: "fixture-only" });
        if (pathname === "/api/gateway/messages/" + conversationId) {
            assert.equal(url.searchParams.get("pagination"), "cursor");
            if (url.searchParams.has("beforeId")) {
                assert.equal(url.searchParams.get("beforeId"), row(51)._id);
                assert.equal(url.searchParams.get("beforeCreatedAt"), createdAt);
                releaseOlder = () => send({ messages: rows(1, 50), hasMore: false, nextCursor: null });
                return;
            }
            return send({ messages: rows(51, 100), hasMore: true, nextCursor: { createdAt, id: row(51)._id } });
        }
        if (url.pathname.startsWith("/api/gateway/")) return send({ data: [], success: true });
        return handle(req, res);
    });
    const io = new SocketServer(server);
    io.on("connection", client => { socket = client; });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    let chrome;
    t.after(async () => {
        await chrome?.close();
        server.closeAllConnections();
        await io.close();
        await app.close();
        if (dirname(resolve(profile)) === resolve(tmpdir())) await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    });
    chrome = await browser(profile);
    const init = `
        localStorage.setItem("chatspark.session.v1.head", JSON.stringify({ v: 1, id: "${transitionId}", op: "login", phase: "eligible" }));
        const redirectSocket = input => {
            const url = new URL(input, location.href);
            if (!url.pathname.startsWith("/socket.io")) return input;
            url.host = location.host;
            url.protocol = url.protocol.startsWith("ws") ? "ws:" : "http:";
            return url.href;
        };
        const open = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function(method, url, ...args) {
            return open.call(this, method, redirectSocket(url), ...args);
        };
        window.WebSocket = new Proxy(WebSocket, {
            construct(target, [url, ...args]) { return new target(redirectSocket(url), ...args); }
        });
        const nativeFetch = window.fetch.bind(window);
        window.fetch = (input, ...args) => nativeFetch(typeof input === "string" ? redirectSocket(input) : input, ...args);
    `;
    const page = await chrome.tab("http://127.0.0.1:" + server.address().port + "/chat", {
        init, ready: 'document.body?.innerText.includes("@peer")',
        cookie: { name: "__Host-chatspark-session", value: "fixture-only" },
    });
    await page(`[...document.querySelectorAll('span,p,h3,h4')].find(el => el.textContent.trim() === "@peer").click(); true`);
    await until(() => page('document.querySelector("[data-virtuoso-scroller]")?.innerText.includes("history message 100")'), 150, "Newest history visibility");
    await until(() => Boolean(socket), 150, "Loopback socket connection");
    await page(`
        window.scroller = document.querySelector("[data-virtuoso-scroller]");
        window.anchor = () => {
          const top = scroller.getBoundingClientRect().top;
          return [...scroller.querySelectorAll("[data-item-index]")].map(el => ({
            text: el.innerText.match(/history message \\d+/)?.[0],
            top: el.getBoundingClientRect().top,
            bottom: el.getBoundingClientRect().bottom,
          })).find(item => item.text && item.top >= top + 100 && item.bottom < top + scroller.clientHeight);
        };
        scroller.scrollTop = 0;
        true
    `);
    await until(() => Boolean(releaseOlder), 150, "Older page request");
    const before = await page("anchor()");
    assert.ok(before?.text);
    socket.emit("receive_message", row(101));
    socket.emit("receive_message", row(101));
    await page("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    releaseOlder();
    await until(() => page("scroller.scrollTop > 100"), 150, "Prepend scroll compensation");
    const after = await page("anchor()");
    assert.equal(after.text, before.text);
    assert.ok(Math.abs(after.top - before.top) < 8, JSON.stringify({ before, after }));
    await page("scroller.scrollTop = scroller.scrollHeight; true");
    await until(() => page('scroller.innerText.includes("history message 101")'), 150, "Live message visibility");
    assert.equal(await page('(scroller.innerText.match(/history message 101/g) || []).length'), 1);
    assert.ok(await page('scroller.innerText.includes("history message 99")'));
    socket.emit("message_unsent", { conversationId, messageId: row(99)._id });
    await until(() => page('!scroller.innerText.includes("history message 99") && (scroller.innerText.match(/This message was unsent/g) || []).length >= 2'),
        150, "Withdrawal from original row and loaded reply");
    const target = { ...row(102), content: "withdrawn browser fixture" };
    socket.emit("receive_message", target);
    await until(() => page('document.querySelector("aside").innerText.includes("withdrawn browser fixture")'));
    socket.emit("message_unsent", { conversationId, messageId: target._id });
    await until(() => page('!document.body.innerText.includes("withdrawn browser fixture")'));
    const quoted = { ...row(103), replyTo: { _id: target._id, content: target.content, isUnsent: false } };
    socket.emit("receive_message", quoted);
    await until(() => page('scroller.innerText.includes("history message 103")'));
    assert.equal(await page('scroller.innerText.includes("withdrawn browser fixture")'), false);
});
