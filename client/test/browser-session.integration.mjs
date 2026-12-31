// Run explicitly with CHROME_PATH pointing to an installed Chromium executable.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
        async tab(url, { init, cookie, measure = false, ready = "Boolean(window.session)" } = {}) {
            const { targetId } = await call("Target.createTarget", { url: init ? "about:blank" : url, newWindow: true });
            const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
            if (init) {
                await call("Page.enable", {}, sessionId);
                if (measure) {
                    await call("Network.enable", {}, sessionId);
                    await call("Network.setCacheDisabled", { cacheDisabled: true }, sessionId);
                    await call("Performance.enable", {}, sessionId);
                }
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
            evaluate.close = () => call("Target.closeTarget", { targetId });
            if (measure) evaluate.metrics = () => call("Performance.getMetrics", {}, sessionId);
            evaluate.viewport = async (width, height, mobile = false) => {
                await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile }, sessionId);
                await call("Emulation.setTouchEmulationEnabled", { enabled: mobile }, sessionId);
            };
            evaluate.type = text => call("Input.insertText", { text }, sessionId);
            evaluate.clipboard = () => call("Browser.grantPermissions", {
                origin: new URL(url).origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
            });
            evaluate.file = async (selector, path) => {
                const { root } = await call("DOM.getDocument", {}, sessionId);
                const { nodeId } = await call("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
                await call("DOM.setFileInputFiles", { nodeId, files: [path] }, sessionId);
            };
            evaluate.screenshot = async filename => {
                const { data } = await call("Page.captureScreenshot", { format: "png" }, sessionId);
                await writeFile(filename, Buffer.from(data, "base64"));
            };
            evaluate.wheelTail = async () => {
                const point = await evaluate(`(() => {
                    const rect = document.querySelector('[data-virtuoso-scroller]').getBoundingClientRect();
                    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
                })()`);
                await call("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: 10000 }, sessionId);
            };
            evaluate.mouse = async (expression, click = false, touch = false, hold = 0) => {
                // Virtualized rows and animated menus can move between being
                // mounted and receiving input. Wait for a stable hit-tested
                // target, then dispatch mouse or touch input to that target.
                if (!click) await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }, sessionId);
                for (let attempt = 0; attempt < 4; attempt++) {
                    await evaluate(`(() => { (${expression})?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return true; })()`);
                    let previous = "", stable = 0, point;
                    await until(async () => {
                        const candidate = await evaluate(`(() => {
                            const el = ${expression};
                            if (!el) return null;
                            const rect = el.getBoundingClientRect();
                            const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
                            return el.contains(document.elementFromPoint(x, y)) ? { x, y, width: rect.width, height: rect.height } : null;
                        })()`);
                        const geometry = JSON.stringify(candidate);
                        stable = candidate && geometry === previous ? stable + 1 : 0;
                        previous = geometry;
                        if (stable < 3) return false;
                        point = { x: candidate.x, y: candidate.y };
                        return true;
                    }, 100, "Mouse target geometry");
                    if (touch) {
                        await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: point.x, y: point.y }] }, sessionId);
                        if (hold) await delay(hold);
                        await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, sessionId);
                        return;
                    }
                    await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, sessionId);
                    if (!click) return;
                    if (!await evaluate(`Boolean((${expression})?.contains(document.elementFromPoint(${point.x}, ${point.y})))`)) continue;
                    await call("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, sessionId);
                    await call("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, sessionId);
                    return;
                }
                throw Error("Mouse target moved before click");
            };
            return evaluate;
        },
        async close() {
            if (child.exitCode === null && child.signalCode === null) {
                await Promise.race([
                    call("Browser.close").catch(() => {}).then(() => closed),
                    delay(5000, undefined, { ref: false }),
                ]);
                if (child.exitCode === null && child.signalCode === null) child.kill();
            }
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

test("Homepage preview works at mobile and desktop widths", { skip: !process.env.CHROME_PATH }, async t => {
    process.env.NODE_ENV = "production";
    const { default: next } = await import("next");
    const app = next({ dev: false, hostname: "127.0.0.1" });
    await app.prepare();
    const server = createServer(app.getRequestHandler()).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => { server.closeAllConnections(); server.close(); await app.close(); });
    const profile = await mkdtemp(join(tmpdir(), "chatspark-home-"));
    const chrome = await browser(profile);
    t.after(async () => {
        await chrome.close();
        if (dirname(resolve(profile)) === resolve(tmpdir())) await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    });
    const page = await chrome.tab("http://127.0.0.1:" + server.address().port, { ready: "Boolean(document.querySelector('#features'))" });
    for (const width of [320, 768, 1440]) {
        await page.viewport(width, 850);
        assert.equal(await page("document.documentElement.scrollWidth <= innerWidth"), true);
    }
    assert.equal(await page("document.body.innerText.includes('Preview · Unreleased')"), true);
    await page.mouse("[...document.querySelectorAll('button')].find(b => b.textContent === 'Simulate reconnection')", true);
    await until(() => page("document.body.innerText.includes('Delivered automatically')"));
});

test("Chromium tabs fence offline logout, refresh and retained-profile restart", { timeout: 90000 }, async t => {
    const profile = await mkdtemp(join(tmpdir(), "chatspark-test-profile-"));
    let identity;
    let reads = 0;
    let logouts = 0;
    const accountId = "123456789012345678901234";
    let issuedAccount = accountId;
    const files = new Map();
    for (const name of ["browser-session", "transition-id", "transition-record", "session", "offline-storage"]) {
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
                window.offlineStorage = await import("/offline-storage");
                window.readOfflineStore = async (table, fixture) => {
                    const database = await new Promise((resolve, reject) => {
                        const request = indexedDB.open("chatspark-offline");
                        request.onsuccess = () => resolve(request.result);
                        request.onerror = () => reject(request.error);
                    });
                    try {
                        return await new Promise((resolve, reject) => {
                            const transaction = database.transaction(table, fixture ? "readwrite" : "readonly");
                            const store = transaction.objectStore(table);
                            const request = fixture ? store.put(fixture) : store.getAll();
                            transaction.oncomplete = () => resolve(request.result);
                            transaction.onabort = () => reject(transaction.error);
                        });
                    } finally { database.close(); }
                };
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
    const conversationId = "255456789012345678901234";
    const rolledBackId = "255456789012345678901235";
    const otherAccount = "123456789012345678901235";
    const foreignTransition = crypto.randomUUID();
    const messageId = "355456789012345678901234";
    const outboxId = crypto.randomUUID();
    await t.test("IndexedDB upgrades version one, retains metadata and aborts a failed batch", async () => {
        await first(`new Promise((resolve, reject) => {
            const open = indexedDB.open("chatspark-offline", 1);
            open.onupgradeneeded = () => {
                for (const name of ["conversations", "messages", "outbox"]) {
                    const table = open.result.createObjectStore(name, { keyPath: ["accountId", "transitionId", "id"] });
                    table.createIndex("account", "accountId");
                    table.createIndex("partition", ["accountId", "transitionId"]);
                }
                open.transaction.objectStore("conversations").put({
                    accountId: "${accountId}", transitionId: session.getState().verifiedTransition, id: "${conversationId}", updatedAt: 99,
                });
            };
            open.onsuccess = () => { open.result.close(); resolve(true); };
            open.onerror = () => reject(open.error);
        })`);
        assert.deepEqual(await first('offlineStorage.initializeOfflineStorage(sessionModule.captureSession())'), { ok: true });
        assert.deepEqual(await first('indexedDB.databases()'), [{ name: "chatspark-offline", version: 3 }]);
        assert.equal((await first('readOfflineStore("conversations")'))[0].updatedAt, 99);
        assert.deepEqual(await first(`offlineStorage.writeOfflineMetadata(sessionModule.captureSession(), [
            { store: "conversations", put: { id: "${conversationId}", updatedAt: 1, token: "fixture" } },
            { store: "messages", put: { id: "${messageId}", conversationId: "${conversationId}", createdAt: 2, content: "fixture" } },
            { store: "outbox", put: { id: "${outboxId}", conversationId: "${conversationId}", queuedAt: 3, kind: "send-message", password: "fixture" } },
        ])`), { ok: true });
        const transitionId = await first('session.getState().verifiedTransition');
        assert.deepEqual(await first('readOfflineStore("messages")'), [
            { accountId, transitionId, id: messageId, conversationId, createdAt: 2 },
        ]);
        assert.deepEqual(await first('readOfflineStore("outbox")'), [
            { accountId, transitionId, id: outboxId, conversationId, queuedAt: 3, kind: "send-message" },
        ]);
        assert.deepEqual(await first(`offlineStorage.writeOfflineMetadata(sessionModule.captureSession(), [
            { store: "conversations", put: { id: "${rolledBackId}", updatedAt: 1 } },
            { store: "outbox", put: { id: "invalid", conversationId: "${conversationId}", queuedAt: 3, kind: "send-message" } },
        ])`), { ok: false, reason: "storage-failed" });
        assert.deepEqual(await first('readOfflineStore("conversations")'), [
            { accountId, transitionId, id: conversationId, updatedAt: 1 },
        ]);
        await first(`readOfflineStore("conversations", {
            accountId: "${otherAccount}", transitionId: "${foreignTransition}", id: "${conversationId}", updatedAt: 8,
        })`);
        assert.deepEqual(await first(`offlineStorage.readOfflineMetadata(sessionModule.captureSession(),
            "conversations", "${conversationId}")`), { ok: true, value: { id: conversationId, updatedAt: 1 } });
        assert.deepEqual(await first(`offlineStorage.readOfflineMetadata(
            { ...sessionModule.captureSession(), accountId: "${otherAccount}" }, "conversations", "${conversationId}")`),
        { ok: false, reason: "session-changed" });
    });
    await t.test("unavailable IndexedDB leaves online session access intact", async () => {
        assert.deepEqual(await first(`(async () => {
            const open = indexedDB.open;
            indexedDB.open = () => { throw new DOMException("Fixture denial", "SecurityError"); };
            try { return await offlineStorage.initializeOfflineStorage(sessionModule.captureSession()); }
            finally { indexedDB.open = open; }
        })()`), { ok: false, reason: "storage-failed" });
        assert.equal(await first('session.getState().status'), "active");
    });
    await t.test("session loss aborts an already queued IndexedDB write", async () => {
        assert.deepEqual(await first(`(async () => {
            const scope = sessionModule.captureSession();
            const originalPut = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function (...args) {
                const request = originalPut.apply(this, args);
                sessionModule.terminateSession();
                return request;
            };
            try {
                return await offlineStorage.writeOfflineMetadata(scope,
                    [{ store: "conversations", put: { id: "${rolledBackId}", updatedAt: 1 } }]);
            } finally { IDBObjectStore.prototype.put = originalPut; }
        })()`), { ok: false, reason: "session-changed" });
        await first("adapter.reconcile()");
        assert.equal(await first('session.getState().status'), "active");
        assert.ok((await first('readOfflineStore("conversations")')).every(row => row.id !== rolledBackId));
    });
    await t.test("a restarted document finishes a previously interrupted purge", async () => {
        const retiredTransition = crypto.randomUUID();
        const eligibleTransition = await first('session.getState().verifiedTransition');
        const marker = "chatspark.session.v1.offline-purge." + retiredTransition;
        const prepared = "chatspark.session.v1.offline-purge." + eligibleTransition;
        await first(`readOfflineStore("conversations", {
            accountId: "${accountId}", transitionId: "${retiredTransition}", id: "${conversationId}", updatedAt: 9,
        })`);
        for (const tab of [first, peer]) {
            await tab(`indexedDB.open = () => { throw new DOMException("Fixture denial", "SecurityError"); }; true`);
        }
        await first(`localStorage.setItem("${marker}", "1"); localStorage.setItem("${prepared}", "1"); adapter.reconcile()`);
        assert.equal(await first(`localStorage.getItem("${marker}")`), "1");
        await first.reload();
        await until(() => first('session.getState().status === "active"'));
        await until(() => first(`localStorage.getItem("${marker}") === null`));
        const rows = await first('readOfflineStore("conversations")');
        assert.ok(rows.some(row => row.transitionId === eligibleTransition));
        assert.ok(rows.some(row => row.transitionId === foreignTransition));
        assert.ok(rows.every(row => row.transitionId !== retiredTransition));
        assert.equal(await first(`localStorage.getItem("${prepared}")`), "1");
        await peer.reload();
        await until(() => peer('session.getState().status === "active"'));
    });
    await peer("window.oldScope = sessionModule.captureSession(); true");
    await peer("window.oldSignal = session.getState().controller.signal; true");
    await first.offline(true);
    assert.equal(await first('adapter.credentialOperation("logout", () => fetch("/logout", { method: "POST" }))'), false);
    await first.offline(false);
    await until(() => peer('oldSignal.aborted && session.getState().status === "locked"'));
    await t.test("offline logout denies reads and clears only the retiring partition", async () => {
        assert.deepEqual(await peer(`offlineStorage.readOfflineMetadata(oldScope, "conversations", "${conversationId}")`),
            { ok: false, reason: "session-changed" });
        await until(async () => (await first('readOfflineStore("conversations")')).length === 1);
        assert.deepEqual(await first('readOfflineStore("conversations")'), [
            { accountId: otherAccount, transitionId: foreignTransition, id: conversationId, updatedAt: 8 },
        ]);
        assert.deepEqual(await first('readOfflineStore("messages")'), []);
        assert.deepEqual(await first('readOfflineStore("outbox")'), []);
    });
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
    assert.deepEqual(await observer(`(async () => {
        window.replacedScope = sessionModule.captureSession();
        return offlineStorage.writeOfflineMetadata(replacedScope, [
            { store: "conversations", put: { id: "${conversationId}", updatedAt: 3 } },
        ]);
    })()`), { ok: true });
    issuedAccount = otherAccount;
    assert.equal(await explicitLogin(), true);
    await reopened("adapter.reconcile()");
    await until(() => observer(`session.getState().accountId === "${issuedAccount}"`));
    await t.test("account replacement fences the old scope and removes its rows", async () => {
        assert.deepEqual(await observer(`offlineStorage.readOfflineMetadata(replacedScope,
            "conversations", "${conversationId}")`), { ok: false, reason: "session-changed" });
        assert.deepEqual(await observer(`offlineStorage.readOfflineMetadata(sessionModule.captureSession(),
            "conversations", "${conversationId}")`), { ok: true });
        await until(async () => (await observer('readOfflineStore("conversations")')).every(row => row.accountId === otherAccount));
        assert.deepEqual(await observer('offlineStorage.initializeOfflineStorage(sessionModule.captureSession())'), { ok: true });
        assert.deepEqual(await observer('readOfflineStore("conversations")'), []);
    });
    await observer("window.disposals = 0; sessionModule.setSocketDisposer(() => window.disposals++); true");
    assert.equal(await reopened('adapter.credentialOperation("delete", async () => true)'), true);
    await until(() => observer('session.getState().status === "locked" && disposals === 1'));
    assert.equal(logouts, 0);
    await t.test("a newer IndexedDB version fails closed without downgrading the schema", async () => {
        assert.equal(await explicitLogin(), true);
        await until(() => observer('session.getState().status === "active"'));
        assert.deepEqual(await observer(`(async () => {
            const scope = sessionModule.captureSession();
            await new Promise((resolve, reject) => {
                const upgrade = indexedDB.open("chatspark-offline", 4);
                upgrade.onsuccess = () => { upgrade.result.close(); resolve(); };
                upgrade.onerror = () => reject(upgrade.error);
            });
            return offlineStorage.initializeOfflineStorage(scope);
        })()`), { ok: false, reason: "storage-failed" });
        assert.deepEqual(await observer('indexedDB.databases()'), [{ name: "chatspark-offline", version: 4 }]);
    });
});


test("Chromium keeps a visible message anchored while older history and a live message arrive", {
    timeout: 900000,
    skip: process.env.CHATSPARK_AUTH_BROWSER !== "1" && process.env.CHATSPARK_HISTORY_BROWSER !== "1" && process.env.CHATSPARK_UI_BROWSER !== "1" && process.env.CHATSPARK_BUNDLE_BROWSER !== "1" && process.env.CHATSPARK_STORE_BROWSER !== "1" && process.env.CHATSPARK_RECEIPT_BROWSER !== "1" && process.env.CHATSPARK_SWITCH_BROWSER !== "1",
}, async t => {
    process.env.NODE_ENV = "production";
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
    const otherConversationId = "234567890123456789012346";
    const peerId = "345678901234567890123456";
    const identity = { accountId, transitionId, issuance: crypto.randomUUID(), isOnboarded: true,
        expiresAt: Date.now() + 2 * 24 * 60 * 60 * 1000 };
    const createdAt = "2026-12-14T09:15:30.123Z";
    const receiptFixture = process.env.CHATSPARK_RECEIPT_BROWSER === "1";
    const row = n => ({ _id: n.toString(16).padStart(24, "0"), senderId: receiptFixture ? accountId : peerId, conversationId,
        createdAt, replyTo: n === 100 ? { _id: (99).toString(16).padStart(24, "0"),
            content: "history message 99", isUnsent: false } : null, status: "sent", content: "history message " + n });
    const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => row(from + i));
    let rejectIdentity = false;
    let finishLogout;
    let rejectProfile = false;
    let profileFailures = 0;
    let releaseOlder;
    let holdOlder;
    let releaseNewest;
    let holdNewest = false;
    let newestReads;
    let socket;
    let omitRegistrationAck = false;
    let registrationRequests = 0;
    let sent;
    let historyConfirmation;
    let snapshotWithdrawn = false;
    let snapshotAccessRevoked = false;
    let outboxEnabled = false;
    let outboxKeyCalls = 0;
    let outboxKeySuccesses = 0;
    let uiFixture = false;
    let codeFixture = false;
    let heldScripts;
    const releaseScripts = [];
    let otherHistory = "empty";
    let releaseOtherHistory;
    let unread = 2;
    let profileWrites = 0;
    let passwordWrites = 0;
    const viewer = { _id: accountId, name: "Avery Morgan", username: "avery", email: "avery@example.test",
        bio: "Building thoughtful things for the web.", privacySettings: { showOnlineStatus: true, readReceipts: true },
        notificationSettings: { notifications: true, emailNotifications: true } };
    const peer = () => ({ _id: peerId, name: uiFixture ? "Maya Chen" : "History peer", username: uiFixture ? "maya" : "peer" });
    const otherPeer = () => ({ _id: "345678901234567890123457", name: uiFixture ? "Jordan Lee" : "Other peer",
        username: uiFixture ? "jordan" : "other", lastSeen: uiFixture ? createdAt : undefined });
    const outboxDeliveries = [];
    const pendingInfo = new Map();
    const switchFixture = process.env.CHATSPARK_SWITCH_BROWSER === "1";
    let switchTrace = [];
    const handleFixture = (req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        const pathname = url.pathname.replace(/\/$/, "");
        if (heldScripts?.has(pathname)) {
            releaseScripts.push(() => handle(req, res));
            return;
        }
        const send = data => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(data)); };
        if (pathname === "/api/auth/identity") {
            if (rejectIdentity) { res.statusCode = 401; return send({ kind: "unauthenticated" }); }
            return send(identity);
        }
        if (pathname === "/api/gateway/auth/logout") {
            finishLogout = () => send({ success: true });
            return;
        }
        if (pathname === "/api/auth/csrf" && finishLogout) { res.statusCode = 503; return res.end(); }
        if (pathname === "/api/gateway/users/profile" && uiFixture && req.method === "PATCH") {
            const chunks = [];
            req.on("data", chunk => chunks.push(chunk));
            req.on("end", () => {
                const { name, bio } = JSON.parse(Buffer.concat(chunks).toString());
                Object.assign(viewer, { name, bio });
                profileWrites++;
                send({ user: viewer });
            });
            return;
        }
        if (pathname === "/api/gateway/users/profile") {
            if (rejectProfile) { profileFailures++; res.statusCode = 503; return send({ code: "TEMPORARILY_UNAVAILABLE" }); }
            return send(uiFixture || process.env.CHATSPARK_STORE_BROWSER === "1" ? viewer : { _id: accountId, name: "Viewer" });
        }
        if (pathname === "/api/gateway/users/upload-profile" && uiFixture) {
            req.resume();
            req.on("end", () => {
                viewer.avatar = "/favicon-32x32.png";
                send({ data: { avatar: viewer.avatar } });
            });
            return;
        }
        if (pathname === "/api/gateway/users/profile-pic" && uiFixture) {
            delete viewer.avatar;
            return send({ success: true });
        }
        if (pathname === "/api/gateway/users/change-password" && uiFixture) {
            passwordWrites++;
            return send({ ok: true });
        }
        if (pathname === "/api/gateway/users/privacy" && uiFixture) {
            viewer.privacySettings.showOnlineStatus = false;
            return send({ settings: viewer.privacySettings });
        }
        if (pathname === "/api/gateway/users/blocked") return send([]);
        if (uiFixture && pathname === "/api/gateway/conversations/" + conversationId + "/read") {
            unread = 0;
            return send({ ok: true });
        }
        if (pathname === "/api/gateway/conversations/" + conversationId) {
            if (snapshotAccessRevoked) { res.statusCode = 404; return send({ message: "Not found" }); }
            return send({ data: { conversationId, user: peer(), canSend: true } });
        }
        if (pathname === "/api/gateway/conversations/" + otherConversationId) return send({ data: {
            conversationId: otherConversationId, user: otherPeer(), canSend: true,
        } });
        if (pathname === "/api/gateway/conversations") return send({ data: [{
            conversationId, user: peer(), lastMessage: uiFixture ? "Thanks! The preview looks good on my phone." : "opening",
            lastMessageAt: uiFixture ? createdAt : undefined, unreadCount: uiFixture ? unread : undefined,
        }, { conversationId: otherConversationId, user: otherPeer() }]
            .filter(row => !snapshotAccessRevoked || row.conversationId !== conversationId) });
        if (pathname === "/api/gateway/auth/socket-ticket") return send({ ticket: "fixture-only" });
        if (pathname === "/api/gateway/health") return send({ reachable: true });
        if (pathname === "/api/gateway/auth/outbox-key") {
            outboxKeyCalls++;
            if (!outboxEnabled) { res.statusCode = 503; return send({ code: "OUTBOX_UNCONFIGURED" }); }
            outboxKeySuccesses++;
            return send({ key: Buffer.alloc(32, 7).toString("base64"), expiresAt: identity.expiresAt });
        }
        if (pathname === "/api/gateway/messages/outbox") {
            const chunks = [];
            req.on("data", chunk => chunks.push(chunk));
            req.on("end", () => {
                const submission = JSON.parse(Buffer.concat(chunks).toString());
                outboxDeliveries.push(submission);
                res.statusCode = 201;
                send({ message: { _id: "456789012345678901234567", senderId: accountId,
                    conversationId: submission.conversationId, clientMessageId: submission.clientMessageId }, restoredChat: false });
            });
            return;
        }
        const infoMatch = pathname.match(/^\/api\/gateway\/messages\/([a-f0-9]{24})\/info$/);
        if (infoMatch) {
            pendingInfo.set(infoMatch[1], send);
            return;
        }
        if (pathname === "/api/gateway/messages/" + otherConversationId) {
            if (uiFixture) {
                const empty = () => send({ messages: [], hasMore: false, nextCursor: null });
                if (otherHistory === "hold") {
                    releaseOtherHistory = empty;
                    return;
                }
                if (otherHistory === "error") {
                    res.statusCode = 500;
                    return send({ message: "Couldn’t load history. Try again." });
                }
                return empty();
            }
            return send({ messages: [{ ...row(200), conversationId: otherConversationId, content: "Other conversation" }], hasMore: false, nextCursor: null });
        }
        if (pathname === "/api/gateway/messages/" + conversationId) {
            if (snapshotAccessRevoked) { res.statusCode = 404; return send({ message: "Not found" }); }
            assert.equal(url.searchParams.get("pagination"), "cursor");
            if (url.searchParams.has("beforeId")) {
                assert.equal(url.searchParams.get("beforeId"), row(51)._id);
                assert.equal(url.searchParams.get("beforeCreatedAt"), createdAt);
                const respond = () => send({ messages: rows(1, 50), hasMore: false, nextCursor: null });
                if (!holdOlder) return respond();
                releaseOlder = () => { holdOlder = false; respond(); };
                return;
            }
            newestReads++;
            const messages = rows(51, 100);
            if (codeFixture) {
                messages[46].content = "Reading **Markdown**, [a safe link](https://example.test) and [unsafe](javascript:alert%281%29).";
                messages[47].content = "```unsupported-language\nunknown fixture code\n```";
                messages[48].content = "function renderFixture(value) {\n  return value.map(item => item.name);\n}";
                messages[49].content = "```typescript\nconst fixtureCode: string = '<img data-injected src=x>';\n```";
            }
            if (uiFixture) {
                messages[44] = { ...messages[44], senderId: accountId, content: "Can you share the settings for the workspace preview?" };
                messages[45] = { ...messages[45], content: "Sure. I moved the defaults into one place so we can change them together." };
                messages[46] = { ...messages[46], senderId: accountId, content: "Nice, that should make the next review easier." };
                messages[47] = { ...messages[47], content: "Here’s the configuration we talked about." };
                messages[48] = { ...messages[48], content: "```typescript\nconst workspace = { name: 'ChatSpark', ready: true };\nconst longValue = '" + "wide code ".repeat(20) + "';\n```" };
                messages[49] = { ...messages[49], senderId: accountId, status: "read", isEdited: true,
                    replyTo: { _id: messages[47]._id, content: messages[47].content }, content: "Thanks! The preview looks good on my phone." };
            }
            if (snapshotWithdrawn) messages[49] = { ...messages[49], isUnsent: true, content: "" };
            if (historyConfirmation) { messages.shift(); messages.push(historyConfirmation); }
            const respond = () => send({ messages, hasMore: true, nextCursor: { createdAt, id: messages[0]._id } });
            if (!holdNewest) return respond();
            releaseNewest = () => { holdNewest = false; respond(); };
            return;
        }
        if (url.pathname.startsWith("/api/gateway/")) return send({ data: [], success: true });
        return handle(req, res);
    };
    const server = createServer((req, res) => {
        if (!switchFixture) return handleFixture(req, res);
        const path = new URL(req.url, "http://127.0.0.1").pathname.replace(/\/$/, "");
        if (!path.startsWith("/api/")) return handleFixture(req, res);
        const entry = { name: req.method + " " + path, start: performance.now() };
        switchTrace.push(entry);
        res.once("finish", () => { entry.ms = performance.now() - entry.start; });
        const pause = req.method !== "GET" ? 0 :
            path.includes("/messages/") ? 80 : path.includes("/conversations/") ? 70 :
                path.endsWith("/conversations") ? 100 : path.endsWith("/users/blocked") ? 55 : 0;
        setTimeout(() => handleFixture(req, res), pause);
    });
    const socketServer = createServer();
    const io = new SocketServer(socketServer, { cors: { origin: true }, transports: ["polling"] });
    io.on("connection", client => {
        socket = client;
        const acknowledge = (name, reply, ack) => {
            if (typeof ack !== "function") return;
            if (!switchFixture) return ack(reply);
            const entry = { name, start: performance.now() };
            switchTrace.push(entry);
            setTimeout(() => { entry.ms = performance.now() - entry.start; ack(reply); }, 25);
        };
        client.on("register_user", ack => {
            registrationRequests++;
            if (omitRegistrationAck) { omitRegistrationAck = false; return; }
            acknowledge("register_user", { ok: true }, ack);
        });
        client.on("get_online_users", ack => { if (!rejectProfile && typeof ack === "function") ack({ ok: true, users: [] }); });
        client.on("set_active_conversation", (payload, ack) => acknowledge("set_active_conversation",
            snapshotAccessRevoked && payload.conversationId === conversationId
                ? { ok: false, code: "UNAVAILABLE" }
                : { ok: true, conversationId: payload.conversationId, canSend: Boolean(payload.conversationId) }, ack));
        client.on("send_message", payload => { sent = payload; });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    socketServer.listen(0, "127.0.0.1");
    await once(socketServer, "listening");
    const previousEndpoint = process.env.AUTH_BACKEND_URL;
    const previousFrontend = process.env.NEXTAUTH_URL;
    const previousLocalHttp = process.env.CHATSPARK_LOCAL_HTTP;
    process.env.AUTH_BACKEND_URL = "http://127.0.0.1:" + socketServer.address().port + "/api";
    process.env.NEXTAUTH_URL = "http://127.0.0.1:" + server.address().port;
    process.env.CHATSPARK_LOCAL_HTTP = "1";
    let chrome;
    t.after(async () => {
        for (const [key, value] of Object.entries({ AUTH_BACKEND_URL: previousEndpoint,
            NEXTAUTH_URL: previousFrontend, CHATSPARK_LOCAL_HTTP: previousLocalHttp })) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await chrome?.close();
        server.closeAllConnections();
        socketServer.closeAllConnections();
        await io.close();
        await new Promise(resolve => server.close(resolve));
        await app.close();
        if (dirname(resolve(profile)) === resolve(tmpdir())) await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    });
    chrome = await browser(profile);
    const frontend = process.env.NEXTAUTH_URL;
    const pollingPath = "/socket.io/?EIO=4&transport=polling";
    const redirected = await fetch(frontend + pollingPath, { redirect: "manual" });
    assert.equal(redirected.status, 308);
    const profilePage = await fetch(new URL(redirected.headers.get("location"), frontend));
    assert.equal(profilePage.status, 200);
    assert.match(profilePage.headers.get("content-type"), /^text\/html/);
    const init = `
        localStorage.setItem("chatspark.session.v1.head", JSON.stringify({ v: 1, id: "${transitionId}", op: "login", phase: "eligible" }));
    `;
    if (switchFixture) {
        const origin = "http://127.0.0.1:" + server.address().port;
        const cookie = { name: "__Host-chatspark-session", value: "fixture-only" };
        const report = (kind, data) => console.log("SWITCH", JSON.stringify({ kind, ...data }));
        for (let run = 1; run <= 7; run++) {
            switchTrace = [];
            const page = await chrome.tab(origin + "/chat", { init, cookie, ready: 'document.body?.innerText.includes("@peer")' });
            try {
                report("startup", { run, registration: switchTrace.find(entry => entry.name === "register_user")?.ms });
                for (const [kind, id, text] of [["uncached", conversationId, "history message 100"],
                    ["uncached", otherConversationId, "Other conversation"], ["revisited", conversationId, "history message 100"]]) {
                    switchTrace = [];
                    const timings = await page(`new Promise((resolve, reject) => {
                        const start = performance.now();
                        let visible;
                        const timer = setTimeout(() => { observer.disconnect(); reject(Error("Switch readiness timed out")); }, 10000);
                        const check = () => {
                            if (!document.querySelector('[data-virtuoso-scroller]')?.innerText.includes(${JSON.stringify(text)})) return;
                            visible ??= performance.now() - start;
                            if (document.body.innerText.includes("Sending is paused until chat is synchronized.")) return;
                            observer.disconnect();
                            clearTimeout(timer);
                            resolve({ visible, ready: performance.now() - start });
                        };
                        const observer = new MutationObserver(check);
                        observer.observe(document.body, { childList: true, subtree: true, attributes: true });
                        document.querySelector('[data-conversation="${id}"]').click();
                    })`);
                    const first = switchTrace[0]?.start;
                    report(kind, { run, ...timings, trace: switchTrace.map(({ name, start, ms }) => ({ name, start: start - first, ms })) });
                }
            } finally {
                await page.close();
            }
        }
        return;
    }
    if (receiptFixture) {
        for (const size of [1, 10, 50, 100]) await t.test(`receipt batch ${size}`, async () => {
            const page = await chrome.tab("http://127.0.0.1:" + server.address().port + "/chat", {
                init: init + `
                    window.receiptCommits = 0;
                    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
                        supportsFiber: true, inject: () => 1,
                        onCommitFiberRoot: () => { window.receiptCommits++; }
                    };
                `,
                ready: 'document.body?.innerText.includes("@peer")',
                cookie: { name: "__Host-chatspark-session", value: "fixture-only" },
            });
            try {
                await page.viewport(1280, 820);
                await page(`document.querySelector('[data-conversation="${conversationId}"]').click(); true`);
                const scroller = "document.querySelector('[data-virtuoso-scroller]')";
                await until(() => page(`${scroller}?.innerText.includes("history message 100")`));
                await until(() => page(`${scroller}.scrollTop = 0; Boolean(document.querySelector('[data-message-id="${row(1)._id}"]'))`), 150, "Older page loaded");
                await page(`${scroller}.scrollTop = ${scroller}.scrollHeight; true`);
                const visible = `document.querySelector('[data-message-id="${row(100)._id}"]')`;
                await until(() => page(`Boolean(${visible}?.querySelector('[aria-label="Sent"]'))`));
                await delay(250);
                const before = await page("window.receiptCommits");
                assert.ok(before > 0, "React commit observer active");
                const receipt = { conversationId, readerId: peerId, messageIds: rows(101 - size, 100).map(row => row._id) };
                for (const duplicate of [false, true]) {
                    const previous = await page("window.receiptCommits");
                    const started = performance.now();
                    socket.emit("messages_read", receipt);
                    await until(() => page(`Boolean(${visible}?.querySelector('[aria-label="Read"]'))`));
                    const observedMs = duplicate ? null : Math.round(performance.now() - started);
                    await delay(250);
                    console.log("RECEIPT BROWSER", JSON.stringify({ size, duplicate,
                        commits: await page("window.receiptCommits") - previous, observedMs }));
                }
            } finally {
                await page.close();
            }
        });
        return;
    }
    if (process.env.CHATSPARK_BUNDLE_BROWSER === "1") {
        const origin = "http://127.0.0.1:" + server.address().port;
        const cookie = { name: "__Host-chatspark-session", value: "fixture-only" };
        const ready = "document.body?.innerText.includes('@peer')";
        const selectPeer = `[...document.querySelectorAll('span,p,h3,h4')].find(el => el.textContent.trim() === "@peer").click()`;
        const scriptPaths = page => page(`performance.getEntriesByType('resource').map(entry => new URL(entry.name).pathname).filter(path => path.endsWith('.js'))`);
        let plainScripts;
        let deferredScripts;
        for (const scenario of ["plain", "code"]) {
            codeFixture = scenario === "code";
            const page = await chrome.tab(origin + "/chat", { init, measure: true, cookie, ready });
            try {
                await page(`window.selectionStart = performance.now(); ${selectPeer}; true`);
                await until(() => page("Boolean(document.querySelector('textarea:not([disabled])')) && document.body.innerText.includes(" +
                    JSON.stringify(codeFixture ? "fixtureCode" : "history message 100") + ")"));
                await page("window.composerReady = performance.now()");
                if (codeFixture) {
                    await until(() => page("document.querySelectorAll('[aria-label=\"Copy code\"]').length >= 3 && Boolean(document.querySelector('code span'))"));
                    assert.equal(await page("document.querySelector('a[href=\"https://example.test\"]')?.rel"), "noopener noreferrer");
                    assert.equal(await page("document.body.innerText.includes('unknown fixture code')"), true);
                    assert.equal(await page(`[...document.querySelectorAll('strong')].some(el => el.textContent === 'Markdown')`), true);
                    assert.equal(await page(`Boolean(document.querySelector('img[data-injected], a[href^="javascript:"]'))`), false);
                }
                const { metrics } = await page.metrics();
                console.log("BUNDLE SCRIPT ms", scenario, metrics.find(metric => metric.name === "ScriptDuration")?.value * 1000);
                console.log("BUNDLE", scenario, await page(`JSON.stringify({
                    sidebarReadyMs: Math.round(window.selectionStart),
                    selectionToComposerMs: Math.round(window.composerReady - window.selectionStart),
                    selectionToReadyMs: Math.round(performance.now() - window.selectionStart),
                    navigationToReadyMs: Math.round(performance.now()),
                    scripts: performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.endsWith('.js'))
                        .map(entry => [new URL(entry.name).pathname, entry.encodedBodySize, entry.decodedBodySize, entry.transferSize])
                })`));
                const scripts = await scriptPaths(page);
                if (codeFixture) deferredScripts = scripts.filter(path => !plainScripts.has(path));
                else plainScripts = new Set(scripts);
            } finally {
                await page.close();
            }
        }
        if (deferredScripts.length) await t.test("late rich modules respect withdrawal and the session gate", async () => {
            heldScripts = new Set(deferredScripts);
            const page = await chrome.tab(origin + "/chat", { init, measure: true, cookie, ready });
            const release = () => {
                heldScripts = undefined;
                for (const respond of releaseScripts.splice(0)) void respond();
            };
            try {
                await page(`${selectPeer}; true`);
                await until(() => releaseScripts.length > 0 && page("document.body.innerText.includes('fixtureCode')"));
                socket.emit("message_unsent", { conversationId, messageId: row(100)._id });
                await until(() => page("document.body.innerText.includes('This message was unsent') && !document.body.innerText.includes('fixtureCode')"));
                release();
                await until(() => page("Boolean(document.querySelector('code span'))"));
                assert.equal(await page("document.body.innerText.includes('fixtureCode')"), false);

                heldScripts = new Set(deferredScripts);
                await page.close();
                const denied = await chrome.tab(origin + "/chat", { init, measure: true, cookie, ready });
                try {
                    await denied(`${selectPeer}; true`);
                    await until(() => releaseScripts.length > 0 && denied("document.body.innerText.includes('fixtureCode')"));
                    await denied(`{
                        const key = "chatspark.session.v1.deny." + crypto.randomUUID();
                        localStorage.setItem(key, "${transitionId}");
                        dispatchEvent(new StorageEvent("storage", { key }));
                    }`);
                    await until(() => denied('!document.querySelector("[data-private-root]")'));
                    release();
                    assert.equal(await denied("document.body.innerText.includes('fixtureCode')"), false);
                } finally {
                    await denied.close();
                }
            } finally {
                release();
                await page.close().catch(() => {});
            }
        });
        return;
    }
    if (process.env.CHATSPARK_STORE_BROWSER === "1") await t.test("chat subscription activity", async subtest => {
        const page = await chrome.tab("http://127.0.0.1:" + server.address().port + "/chat", {
            init, ready: 'document.body?.innerText.includes("@peer")',
            cookie: { name: "__Host-chatspark-session", value: "fixture-only" },
        });
        subtest.after(() => page.close());
        await page.viewport(1280, 820);
        const conversation = id => `document.querySelector('[data-conversation="${id}"]')`;
        const scrollerText = content => `document.querySelector('[data-virtuoso-scroller]')?.innerText.includes(${JSON.stringify(content)})`;
        const otherPeerId = otherPeer()._id;
        const composer = "document.querySelector('textarea[aria-label=Message]')";
        await page(`${conversation(conversationId)}.click(); true`);
        await until(() => page(scrollerText("history message 100")), 150, "Active history");
        await until(() => Boolean(socket), 150, "Loopback socket");
        const profile = await page("Boolean(window.chatProfile)");
        const sample = async (name, action, ready) => {
            if (profile) await page("Object.keys(window.chatProfile).forEach(key => window.chatProfile[key] = 0)");
            const start = performance.now();
            await action();
            if (ready) await until(ready, 150, name);
            const observedMs = ready ? Math.round(performance.now() - start) : null;
            await delay(250);
            const counters = profile ? await page("window.chatProfile") : {};
            console.log("CHAT PROFILE", JSON.stringify({ name, observedMs, ...counters }));
            return counters;
        };
        const inactive = await sample("inactive arrival", () => socket.emit("receive_message", {
            ...row(201), senderId: otherPeerId, conversationId: otherConversationId, content: "Inactive fixture arrival",
        }), () => page(`${conversation(otherConversationId)}.innerText.includes("Inactive fixture arrival")`));
        assert.equal(await page(scrollerText("Inactive fixture arrival")), false);
        assert.equal(await page(`document.querySelector('[data-conversation]').dataset.conversation === "${otherConversationId}"`), true);
        assert.equal(await page(`Boolean(${conversation(otherConversationId)}.querySelector('[aria-label="1 unread messages"]'))`), true);
        const active = await sample("active arrival", () => socket.emit("receive_message", row(202)),
            () => page(scrollerText("history message 202")));
        const inactiveTyping = await sample("inactive typing", () => socket.emit("typing", {
            conversationId: otherConversationId, userId: otherPeerId,
        }));
        assert.equal(await page("document.body.innerText.includes('is typing')"), false);
        await sample("active typing", () => socket.emit("typing", { conversationId, userId: peerId }),
            () => page("document.body.innerText.includes('is typing')"));
        const sidebar = await sample("sidebar presence", () => socket.emit("user_online", { userId: otherPeerId }),
            () => page(`Boolean(${conversation(otherConversationId)}.querySelector('[aria-label="Active now"]'))`));
        socket.emit("stop_typing", { conversationId, userId: peerId });
        await until(() => page("!document.body.innerText.includes('is typing')"));
        await page(`${composer}.focus(); true`);
        await sample("composer input", () => page.type("Profile draft"), () => page(`${composer}.value === 'Profile draft'`));
        await sample("conversation switch", () => page(`${conversation(otherConversationId)}.click(); true`),
            () => page(scrollerText("Other conversation")));
        await page(`${conversation(conversationId)}.click(); true`);
        await until(() => page(`${composer}?.value === 'Profile draft'`), 150, "Conversation draft restored");
        if (process.env.CHATSPARK_STORE_EXPECT_NARROW === "1") {
            assert.ok(profile, "Profiling counters must be installed");
            assert.equal(inactive.map, 0);
            assert.equal(inactive.window, 0);
            assert.equal(inactiveTyping.window, 0);
            assert.equal(sidebar.window, 0);
            assert.ok(active.map > 0);
        }
    });
    await t.test("verified sessions leave guest routes and guests leave protected routes", async () => {
        const origin = "http://127.0.0.1:" + server.address().port;
        for (const path of ["/sign-in", "/sign-up"]) {
            const response = await fetch(origin + path, { headers: { cookie: "__Host-chatspark-session=fixture-only" } });
            assert.equal(response.status, 200);
            assert.doesNotMatch(await response.text(), /<form\b/);
        }
        const page = await chrome.tab(origin + "/sign-in", {
            init, ready: 'location.pathname === "/chat"',
            cookie: { name: "__Host-chatspark-session", value: "fixture-only" },
        });
        try {
            await until(() => page('Boolean(document.querySelector("[data-private-root]"))'));
            await page('window.beforeGuestNavigation = true; location.assign("/sign-up"); true');
            await until(() => page('!window.beforeGuestNavigation && location.pathname === "/chat" && Boolean(document.querySelector("[data-private-root]"))'));
            identity.isOnboarded = false;
            await page('location.assign("/sign-in"); true');
            await until(() => page('location.pathname === "/onboarding" && Boolean(document.querySelector("[data-private-root]"))'));
        } finally {
            identity.isOnboarded = true;
            await page.close();
        }
        const guest = await chrome.tab(origin + "/chat", {
            init: 'localStorage.removeItem("chatspark.session.v1.head")',
            ready: 'location.pathname === "/sign-in" && document.body?.innerText.includes("Welcome back")',
        });
        await guest.close();
        rejectIdentity = true;
        try {
            const expired = await chrome.tab(origin + "/profile", {
                init: init.replace(transitionId, crypto.randomUUID()),
                ready: 'location.pathname === "/sign-in" && document.body?.innerText.includes("Welcome back")',
                cookie: { name: "__Host-chatspark-session", value: "expired-fixture" },
            });
            await expired.close();
        } finally { rejectIdentity = false; }
    });
    await t.test("initiating tab stays on the protected shell until logout settles", async () => {
        const origin = "http://127.0.0.1:" + server.address().port;
        identity.transitionId = crypto.randomUUID();
        const page = await chrome.tab(origin + "/profile", {
            init: init.replace(transitionId, identity.transitionId),
            ready: 'Boolean(document.querySelector("[data-private-root]"))',
            cookie: { name: "__Host-chatspark-session", value: "fixture-only" },
        });
        try {
            const security = '[...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Security")';
            await until(() => page(`Boolean(${security})`));
            await page(`(${security}).click(); true`);
            const signOut = '[...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Sign out")';
            await page.mouse(signOut, true);
            await until(() => Boolean(finishLogout), 150, "Backend logout started");
            assert.equal(await page('location.pathname === "/profile" && !document.querySelector("[data-private-root]")'), true);
            finishLogout();
            await until(() => page('location.pathname === "/sign-in"'));
        } finally {
            finishLogout = undefined;
            identity.transitionId = transitionId;
            await page.close();
        }
    });
    if (process.env.CHATSPARK_AUTH_BROWSER === "1") return;
    const historyRuns = Number(process.env.CHATSPARK_HISTORY_RUNS ?? 5);
    assert.ok(Number.isInteger(historyRuns) && historyRuns >= 1 && historyRuns <= 5);
    if (process.env.CHATSPARK_UI_BROWSER === "1") await t.test("Settings and chat redesign across six widths", async subtest => {
        uiFixture = true;
        subtest.after(() => { uiFixture = false; });
        newestReads = 0;
        const url = "http://127.0.0.1:" + server.address().port;
        const cookie = { name: "__Host-chatspark-session", value: "fixture-only" };
        const directory = process.env.CHATSPARK_UI_SCREENSHOTS;
        if (directory) await mkdir(directory, { recursive: true });
        const screenshot = async (page, name) => {
            if (!directory) return;
            await page("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))");
            await page.screenshot(join(directory, name + ".png"));
        };
        const byText = (text, selector = "button") => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.getClientRects().length && el.innerText.trim() === ${JSON.stringify(text)})`;
        const settings = await chrome.tab(url + "/profile", { init, cookie, ready: "Boolean(document.querySelector('#name'))" });
        subtest.after(() => settings.close());
        const save = byText("Save changes");
        assert.equal(await settings(`${save}.disabled`), true);
        assert.equal(await settings("document.querySelector('#email').readOnly"), true);
        assert.equal(await settings("document.body.innerText.includes('Read only')"), true);
        await settings.viewport(1440, 900);
        await screenshot(settings, "settings-desktop");
        await settings.viewport(390, 844, true);
        await screenshot(settings, "settings-mobile");
        const widths = [320, 375, 390, 768, 1024, 1440];
        for (const width of widths) {
            await settings.viewport(width, 820, width < 768);
            assert.equal(await settings("innerWidth"), width);
            assert.equal(await settings("document.documentElement.scrollWidth <= innerWidth"), true, `Settings at ${width}px`);
        }
        await settings.viewport(375, 700, true);
        await settings.file('input[type="file"]', resolve("README.md"));
        await until(() => settings("document.body.innerText.includes('Choose a JPG, PNG, WebP, or GIF image.')"));
        await settings.file('input[type="file"]', resolve("app/favicon-32x32.png"));
        await until(() => settings("document.body.innerText.includes('Change photo')"));
        await settings.mouse(byText("Remove"), true);
        await until(() => settings("document.body.innerText.includes('Upload photo')"));
        await settings.mouse("document.querySelector('#name')", true);
        await settings.type(" Q");
        await until(() => settings(`!${save}.disabled`));
        const bioLength = await settings("document.querySelector('#bio').value.length");
        await settings.mouse("document.querySelector('#bio')", true);
        await settings.type("!");
        assert.equal(await settings("document.querySelector('#settings-bio-help [aria-label]').textContent"), `${bioLength + 1} / 200`);
        await settings.viewport(375, 480, true);
        await until(() => settings(`(() => {
            const box = ${save}.getBoundingClientRect();
            return box.top >= visualViewport.offsetTop && box.bottom <= visualViewport.offsetTop + visualViewport.height + 1;
        })()`), 30, "Pending Save stays inside the shortened mobile viewport");
        await settings.viewport(390, 844, true);
        await screenshot(settings, "settings-save-mobile");
        await settings.mouse(byText("Notifications"), true);
        assert.equal(await settings("document.querySelector('#profile').hidden"), true);
        assert.equal(await settings("document.querySelector('#notifications [role=switch]').getAttribute('aria-checked')"), "true");
        await settings.mouse(byText("Privacy"), true);
        await settings.mouse("document.querySelector('[aria-label=\"Show online status\"]')", true);
        await until(() => settings("document.querySelector('[aria-label=\"Show online status\"]').getAttribute('aria-checked') === 'false'"));
        await settings.mouse(byText("Profile", "nav button"), true);
        assert.match(await settings("document.querySelector('#name').value"), / Q/);
        assert.equal(await settings("window.dispatchEvent(new Event('beforeunload', { cancelable: true }))"), false);
        await settings("window.confirm = () => false; true");
        await settings.mouse(byText("Back to chat", "a"), true);
        assert.equal(await settings("location.pathname"), "/profile");
        await settings.mouse(save, true);
        await until(() => settings("document.body.innerText.includes('Changes saved.')"));
        assert.equal(profileWrites, 1);
        assert.equal(await settings(`${save}.disabled`), true);
        await settings.mouse(byText("Security"), true);
        for (const [id, value] of [["current", "fixture-current"], ["new", "fixture-updated"], ["confirm", "fixture-mismatch"]]) {
            await settings.mouse(`document.querySelector('#password-${id}')`, true);
            await settings.type(value);
        }
        await settings.mouse(byText("Update password"), true);
        assert.equal(await settings("document.activeElement.id"), "password-confirm");
        assert.equal(passwordWrites, 0);
        await settings("document.querySelector('#password-confirm').select(); true");
        await settings.type("fixture-updated");
        await settings.mouse(byText("Update password"), true);
        await until(() => settings("document.body.innerText.includes('Password updated.')"));
        assert.equal(passwordWrites, 1);

        viewer.privacySettings.showOnlineStatus = true;
        const page = await chrome.tab(url + "/chat", { init, cookie, ready: "Boolean(document.querySelector('[data-conversation]'))" });
        subtest.after(() => page.close());
        const peer = `document.querySelector('[data-conversation="${conversationId}"]')`;
        const other = `document.querySelector('[data-conversation="${otherConversationId}"]')`;
        const back = "document.querySelector('[aria-label=\"Back to conversations\"]')";
        const draft = "document.querySelector('textarea[aria-label=Message]')";
        const welcome = "document.body.innerText.includes('There are no messages in this conversation yet.')";
        await page.viewport(390, 844, true);
        assert.equal(await page("document.body.innerText.includes('Connected')"), false);
        await screenshot(page, "chat-list-mobile");
        assert.equal(await page("getComputedStyle(document.querySelector('main')).visibility"), "hidden");
        await page.mouse("document.querySelector('[aria-label=\"Search conversations\"]')", true);
        await page.type("Maya Chen");
        await until(() => page(`Boolean(${peer}) && !(${other})`));
        await page.mouse("document.querySelector('[aria-label=\"Clear conversation search\"]')", true);
        await page.mouse(peer, true);
        await until(() => page("Boolean(document.querySelector('[aria-label=\"Copy code\"]'))"));
        await until(() => page("document.querySelector('[aria-label=Read]') !== null"));
        const lastAction = `document.querySelector('[data-message-id="${row(100)._id}"] [aria-label="Message actions"]')`;
        const actionVisible = `(() => {
            const rect = (${lastAction})?.getBoundingClientRect();
            return !!rect && rect.top > 64 && rect.bottom < innerHeight - 60;
        })()`;
        await until(() => page(actionVisible), 150, "Newest message painted in mobile viewport");
        await page.clipboard();
        await page.mouse("document.querySelector('[aria-label=\"Copy code\"]')", true, true);
        assert.match(await page("navigator.clipboard.readText()"), /const workspace/);
        await until(() => page(`(() => {
            const code = document.querySelector('[aria-label="typescript code"]');
            return [code, code?.querySelector("pre")].some(el =>
                el && el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === "auto");
        })()`), 40, "Wide code scrolls within its panel");
        await page.wheelTail();
        await screenshot(page, "chat-mobile");
        await page.viewport(1440, 900);
        await page.wheelTail();
        await page.mouse("document.querySelector('main header')");
        await screenshot(page, "chat-desktop");
        assert.equal(await page(`getComputedStyle(${lastAction}).opacity`), "0");
        await page.mouse(`(${lastAction}).parentElement`);
        assert.equal(await page(`getComputedStyle(${lastAction}).opacity`), "1");
        await page.mouse("document.querySelector('main header')");
        await page(`${lastAction}.focus({ preventScroll: true }); true`);
        assert.equal(await page(`getComputedStyle(${lastAction}).opacity`), "1");
        await page(`${lastAction}.blur(); true`);
        for (const width of widths) {
            await page.viewport(width, 820, width < 768);
            assert.equal(await page("innerWidth"), width);
            assert.equal(await page("document.documentElement.scrollWidth <= innerWidth"), true, `Chat at ${width}px`);
            assert.equal(await page("document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth"), true);
        }
        await page.viewport(390, 844, true);
        await until(async () => {
            if (await page(actionVisible)) return true;
            await page.wheelTail();
            return false;
        }, 75, "Newest mobile message remains reachable after resize");
        await page.mouse(`(${lastAction}).parentElement.firstElementChild`, true, true, 650);
        await until(() => page("!!document.querySelector('[role=menuitem]')"), 40, "Long press opens message actions");
        const reply = byText("Reply", "[role=menuitem]");
        await until(() => page(`(() => { const item = ${reply}; if (!item) return false; const rect = item.getBoundingClientRect(); return item.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)); })()`), 40, "Reply action is hit-testable after long press").catch(async error => {
            const geometry = await page(`(() => {
                const rect = (${reply})?.getBoundingClientRect();
                const hit = rect && document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
                return { reply: rect?.toJSON(), hit: hit?.outerHTML.slice(0, 250), viewport: [innerWidth, innerHeight] };
            })()`);
            throw Error(`${error.message} ${JSON.stringify(geometry)}`, { cause: error });
        });
        await screenshot(page, "chat-actions-mobile");
        await page.mouse(byText("Reply", "[role=menuitem]"), true, true);
        await until(() => page("Boolean(document.querySelector('[aria-label=\"Cancel reply\"]'))"), 100, "Touch action opens reply composer");
        await page.mouse("document.querySelector('[aria-label=\"Cancel reply\"]')", true);
        await page.mouse(lastAction, true, true);
        await until(() => page("!!document.querySelector('[role=menuitem]')"), 40, "The accessible action button also opens the menu");
        await page.mouse(byText("Reply", "[role=menuitem]"), true, true);
        await until(() => page("Boolean(document.querySelector('[aria-label=\"Cancel reply\"]'))"));
        await page.mouse("document.querySelector('[aria-label=\"Cancel reply\"]')", true);
        await page.mouse(draft, true);
        await page.type("Retained mobile draft");
        await page.viewport(667, 340, true);
        assert.equal(await page(`${draft}.getBoundingClientRect().bottom <= visualViewport.height`), true);
        await page.mouse(back, true);
        await until(() => page(`getComputedStyle(${peer}).visibility === "visible"`));
        await until(() => page(`document.activeElement === ${peer}`), 30, "Mobile back restores focus to selected row");
        otherHistory = "hold";
        await page.mouse(other, true);
        await until(() => typeof releaseOtherHistory === "function");
        assert.equal(await page(welcome), false);
        assert.equal(await page("document.body.innerText.includes('Loading conversation history')"), true);
        otherHistory = "empty";
        releaseOtherHistory();
        await until(() => page(welcome));
        assert.equal(await page("document.querySelector('main h2')?.textContent"), "Jordan Lee");
        assert.equal(await page("document.body.innerText.includes('Say hello to Jordan')"), true);
        assert.equal(await page(`${draft}.value`), "");
        assert.equal(await page("document.body.innerText.includes('Last seen ') && !document.body.innerText.includes('T09:15:30')"), true);
        await page.viewport(390, 844, true);
        await screenshot(page, "empty-mobile");
        await page.viewport(1440, 900);
        await screenshot(page, "empty-desktop");
        await page.viewport(390, 844, true);
        otherHistory = "hold";
        releaseOtherHistory = undefined;
        viewer.privacySettings.showOnlineStatus = false;
        const previousSocket = socket;
        socket.conn.close();
        await until(() => page("Boolean(document.querySelector('[data-chat-recovery]'))"), 100, "Reconnect masks the previous empty history");
        assert.equal(await page(welcome), false);
        assert.equal(await page("document.querySelector('[data-chat-recovery]').getBoundingClientRect().height < innerHeight / 2"), true);
        await until(() => typeof releaseOtherHistory === "function", 150, "Reconnect requests fresh empty history");
        otherHistory = "empty";
        releaseOtherHistory();
        await until(() => socket && socket !== previousSocket, 150, "Replacement socket connects");
        await until(() => page(welcome), 150, "Starter prompts return after reconnect authorization");
        assert.equal(await page("document.body.innerText.includes('Last seen ')"), false);
        await page.mouse(byText("Say hello"), true);
        assert.match(await page(`${draft}.value`), /^Hey Jordan!/);
        assert.equal(sent, undefined);
        await page("history.back(); true");
        await until(() => page(`getComputedStyle(${peer}).visibility === "visible"`));
        await page.mouse(peer, true);
        await until(() => page(`${draft}?.value === "Retained mobile draft"`));
        await page.mouse(back, true);
        await until(() => page(`getComputedStyle(${other}).visibility === "visible"`));
        otherHistory = "error";
        await page.mouse(other, true);
        await until(() => page("document.body.innerText.includes('Retry loading history')"));
        assert.equal(await page(welcome), false);
    });
    if (process.env.CHATSPARK_HISTORY_BROWSER !== "1") return;
    for (let run = 1; run <= historyRuns; run++) await t.test(`history prepend ${run}/${historyRuns}`, async subtest => {
        rejectProfile = true;
        profileFailures = 0;
        subtest.after(() => { rejectProfile = false; });
        socket = undefined;
        omitRegistrationAck = true;
        registrationRequests = 0;
        releaseOlder = undefined;
        holdOlder = true;
        newestReads = 0;
        sent = undefined;
        historyConfirmation = undefined;
        snapshotWithdrawn = false;
        snapshotAccessRevoked = false;
        outboxEnabled = false;
        outboxKeyCalls = 0;
        outboxKeySuccesses = 0;
        const page = await chrome.tab("http://127.0.0.1:" + server.address().port + "/chat", {
            init, ready: 'document.body?.innerText.includes("@peer")',
            cookie: { name: "__Host-chatspark-session", value: "fixture-only" },
        });
        subtest.after(() => page.close());
        await page.viewport(764, 472);
        await until(() => page('window.innerWidth === 764 && window.innerHeight === 472'));
        await page(`[...document.querySelectorAll('span,p,h3,h4')].find(el => el.textContent.trim() === "@peer").click(); true`);
        await until(() => page('document.querySelector("[data-virtuoso-scroller]")?.innerText.includes("history message 100")'), 150, "Newest history visibility");
        await until(() => Boolean(socket), 150, "Loopback socket connection");
        await until(() => registrationRequests >= 2, 150, "Registration recovered after missing acknowledgement");
        assert.equal(socket.conn.transport.name, "polling");
        await until(() => profileFailures > 0, 150, "Profile refresh failed independently");
        await page(`
            window.scroller = document.querySelector("[data-virtuoso-scroller]");
            window.anchor = () => {
              const top = scroller.getBoundingClientRect().top;
              return [...scroller.querySelectorAll("[data-item-index]")].map(el => ({
                text: el.innerText.match(/history message \\d+/)?.[0],
                id: el.querySelector('[data-message-id]')?.dataset.messageId,
                top: el.getBoundingClientRect().top,
                bottom: el.getBoundingClientRect().bottom,
              })).find(item => item.text && item.top >= top + 100 && item.bottom < top + scroller.clientHeight);
            };
            window.stableLayout = async () => {
                await document.fonts.ready;
                return new Promise((resolve, reject) => {
                    let previous = '', stable = 0, frames = 0;
                    const measure = () => {
                        const geometry = JSON.stringify([scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight,
                            ...[...scroller.querySelectorAll('[data-item-index]')].map(el =>
                                [el.dataset.itemIndex, el.getBoundingClientRect().top, el.getBoundingClientRect().height])]);
                        stable = geometry === previous ? stable + 1 : 0;
                        previous = geometry;
                        if (stable >= 6) resolve(anchor());
                        else if (++frames >= 180) reject(Error('History layout did not stabilize'));
                        else requestAnimationFrame(measure);
                    };
                    requestAnimationFrame(measure);
                });
            };
            scroller.scrollTop = 0;
            true
        `);
        await until(() => Boolean(releaseOlder), 150, "Older page request");
        const before = await page("stableLayout()");
        assert.ok(before?.text && before.id);
        socket.emit("receive_message", row(101));
        socket.emit("receive_message", row(101));
        await page("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
        releaseOlder();
        await until(() => page("scroller.scrollTop > 100"), 150, "Prepend scroll compensation");
        await until(() => page('!scroller.innerText.includes("Loading history...") && [...scroller.querySelectorAll("[data-item-index]")].some(el => Number(el.dataset.itemIndex) < 100000)'), 150, "Older page committed");
        const after = await page("stableLayout()");
        const originalTop = await page(`scroller.querySelector('[data-message-id="${before.id}"]')?.closest('[data-item-index]')?.getBoundingClientRect().top`);
        console.log(`History run ${run}: ${JSON.stringify({ before, after, displacement: originalTop === undefined ? null : Math.abs(originalTop - before.top) })}`);
        assert.equal(after.text, before.text);
        assert.equal(after.id, before.id);
        assert.ok(Math.abs(after.top - before.top) < 8, JSON.stringify({ before, after }));
        const readsBeforeFocus = newestReads;
        const scrollBeforeFocus = await page(`
            window.focusDraft = document.querySelector("textarea");
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(focusDraft, "retained focus draft");
            focusDraft.dispatchEvent(new Event("input", { bubbles: true }));
            Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
            document.dispatchEvent(new Event("visibilitychange"));
            scroller.scrollTop
        `);
        await page(`
            delete document.visibilityState;
            document.dispatchEvent(new Event("visibilitychange"));
            window.dispatchEvent(new Event("focus"));
            true
        `);
        assert.equal(await page('document.querySelector("[data-virtuoso-scroller]") === scroller'), true);
        assert.equal(await page('document.querySelector("textarea") === focusDraft && focusDraft.value === "retained focus draft"'), true);
        assert.equal(await page("scroller.scrollTop"), scrollBeforeFocus);
        assert.equal(newestReads, readsBeforeFocus);
        await page(`
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(focusDraft, "");
            focusDraft.dispatchEvent(new Event("input", { bubbles: true }));
            true
        `);
        await page("scroller.scrollTop = scroller.scrollHeight; true");
        await until(() => page('scroller.innerText.includes("history message 101")'), 150, "Live message visibility");
        assert.equal(await page('(scroller.innerText.match(/history message 101/g) || []).length'), 1);
        assert.equal(await page(`document.querySelector('[data-message-id="${row(101)._id}"]').innerText.includes("Reply")`), false);
        assert.ok(await page('scroller.innerText.includes("history message 99")'));
        socket.emit("message_unsent", { conversationId, messageId: row(99)._id });
        await until(() => page('!scroller.innerText.includes("history message 99") && (scroller.innerText.match(/This message was unsent/g) || []).length >= 2'),
            150, "Withdrawal from original row and loaded reply");
        const target = { ...row(102), content: "withdrawn browser fixture" };
        socket.emit("receive_message", target);
        await until(() => page('document.querySelector("aside").textContent.includes("withdrawn browser fixture")'), 100, "Hidden mobile list retains its current summary");
        socket.emit("message_unsent", { conversationId, messageId: target._id });
        await until(() => page('!document.body.innerText.includes("withdrawn browser fixture") && !document.querySelector("aside").textContent.includes("withdrawn browser fixture")'));
        const quoted = { ...row(103), replyTo: { _id: target._id, content: target.content, isUnsent: false } };
        socket.emit("receive_message", quoted);
        await until(() => page('scroller.innerText.includes("history message 103")'));
        assert.equal(await page('scroller.innerText.includes("withdrawn browser fixture")'), false);

        // The desktop menu is used for actual composer actions after the anchoring measurement.
        await page.viewport(1100, 700);
        await until(() => page('window.innerWidth === 1100'));
        const select = name => page.mouse(`[...document.querySelectorAll('aside button')].find(el => el.innerText.includes(${JSON.stringify(name)}))`, true);
        const draft = 'textarea[placeholder="Type a message..."]';
        const setDraft = text => page(`(() => { const el = document.querySelector(${JSON.stringify(draft)}); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        const openMenu = async (id, action) => {
            const trigger = `document.querySelector('[data-message-id="${id}"] [data-slot="dropdown-menu-trigger"]')`;
            const item = `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.innerText.trim() === ${JSON.stringify(action)})`;
            await until(() => page(`Boolean(${trigger})`), 150, "Message action trigger");
            await until(async () => {
                if (!await page(`Boolean(${trigger})`)) return false;
                if (await page(`getComputedStyle(${trigger}).pointerEvents === 'auto'`)) return true;
                await page.mouse(`${trigger}?.closest('.group.relative')`);
                return page(`Boolean(${trigger} && getComputedStyle(${trigger}).pointerEvents === 'auto')`);
            }, 4, "Message action trigger revealed");
            await page.mouse(trigger, true);
            await until(() => page(`Boolean(${item})`), 150, `Message action menu (${action})`);
            await page.mouse(item, true);
        };

        await setDraft("optimistic fixture text");
        await page(`document.querySelector(${JSON.stringify(draft)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`);
        await until(() => Boolean(sent), 150, "Optimistic message dispatch");
        assert.match(sent.clientMessageId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        await until(() => page('document.querySelector("[data-message-id^=optimistic_]")?.innerText.includes("optimistic fixture text")'), 150, "Optimistic row");
        await page('window.optimisticNode = document.querySelector("[data-message-id^=optimistic_]"); true');
        const confirmed = { ...row(104), senderId: accountId, content: sent.content, tempId: sent.tempId,
            clientMessageId: sent.clientMessageId, createdAt: new Date().toISOString() };
        socket.emit("receive_message", confirmed);
        await until(() => page(`Boolean(document.querySelector('[data-message-id="${confirmed._id}"]'))`), 150, "Canonical optimistic confirmation");
        assert.equal(await page(`document.querySelector('[data-message-id="${confirmed._id}"]') === optimisticNode`), true);
        assert.equal(await page('(document.querySelector("[data-virtuoso-scroller]").innerText.match(/optimistic fixture text/g) || []).length'), 1);

        await setDraft("accepted with lost confirmation");
        await page(`document.querySelector(${JSON.stringify(draft)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`);
        await until(() => sent?.content === "accepted with lost confirmation", 150, "Ambiguous message dispatched");
        historyConfirmation = { ...row(108), senderId: accountId, content: sent.content,
            clientMessageId: sent.clientMessageId, createdAt: new Date().toISOString() };
        socket.emit("message_failed", { tempId: sent.tempId });
        await until(() => page(`Boolean(document.querySelector('[data-message-id="${historyConfirmation._id}"]'))`),
            150, "Canonical history confirms the ambiguous submission");
        assert.equal(await page('document.querySelectorAll("[aria-label=\\"Delivery unconfirmed\\"]").length'), 0);
        historyConfirmation = undefined;

        await setDraft("index unavailable fixture");
        await page(`document.querySelector(${JSON.stringify(draft)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`);
        await until(() => sent?.content === "index unavailable fixture", 150, "Rejected message dispatched");
        socket.emit("message_failed", { tempId: sent.tempId, code: "MESSAGE_INDEX_UNAVAILABLE" });
        await until(() => page('scroller.innerText.includes("Contact support before retrying.")'), 150, "Index failure has actionable feedback");

        await setDraft("ordinary text draft");
        await openMenu(confirmed._id, "Edit");
        await until(() => page(`Boolean(document.querySelector('[data-message-id="${confirmed._id}"] textarea'))`), 150, "Inline edit opened");
        socket.emit("message_unsent", { conversationId, messageId: confirmed._id });
        await until(() => page(`!document.querySelector('[data-message-id="${confirmed._id}"] textarea') && !document.body.innerText.includes('optimistic fixture text')`), 150, "Withdrawal closes active edit");
        assert.equal(await page(`document.querySelector(${JSON.stringify(draft)}).value`), "ordinary text draft");

        const replyTarget = { ...row(105), content: "retained composer fixture", createdAt: new Date().toISOString() };
        socket.emit("receive_message", replyTarget);
        await until(() => page(`Boolean(document.querySelector('[data-message-id="${replyTarget._id}"]'))`), 150, "Reply target visible");
        await openMenu(replyTarget._id, "Reply");
        await until(() => page('document.body.innerText.includes("Replying")'), 150, "Reply composer opened");
        await select("@other");
        await until(() => page('document.querySelector("[data-virtuoso-scroller]")?.innerText.includes("Other conversation")'), 150, "Other conversation selected");
        assert.equal(await page('document.querySelector("main").innerText.includes("Replying")'), false);
        assert.equal(await page(`document.querySelector(${JSON.stringify(draft)}).value`), "");
        socket.emit("message_unsent", { conversationId, messageId: replyTarget._id });
        await until(() => page('!document.querySelector("aside").innerText.includes("retained composer fixture")'), 150, "Nonselected withdrawal invalidates preview");
        const previousReads = newestReads;
        await select("@peer");
        try {
            // The conversation may reopen at a retained reading position. Verify
            // the selected header and rendered history, then navigate to the tail
            // before checking message 100 and the retained composer assertions.
            await until(() => page('document.querySelector("main header")?.innerText.includes("History peer") && /history message \\d+/.test(document.querySelector("[data-virtuoso-scroller]")?.innerText ?? "")'), 150, "Original conversation history");
            await until(() => newestReads > previousReads, 150, "Returned conversation history request");
            await until(async () => {
                if (await page('document.querySelector("[data-virtuoso-scroller]")?.innerText.includes("history message 100")')) return true;
                await page.wheelTail();
                return false;
            }, 150, "Return to original conversation");
        } catch (error) {
            console.log("Return diagnostic", await page(`(() => { const scroller = document.querySelector('[data-virtuoso-scroller]');
                return { header: document.querySelector('main header')?.innerText, sidebar: document.querySelector('aside')?.innerText,
                    scrollTop: scroller?.scrollTop, scrollHeight: scroller?.scrollHeight, rows: scroller?.innerText.slice(0, 600) }; })()`));
            throw error;
        }
        assert.equal(await page('document.querySelector("main").innerText.includes("Replying")'), false);
        assert.equal(await page('document.body.innerText.includes("retained composer fixture")'), false);
        assert.equal(await page(`document.querySelector(${JSON.stringify(draft)}).value`), "ordinary text draft");
        if (run === 1) {
            const a = { ...row(106), content: "obsolete info fixture" };
            const b = { ...row(107), content: "current info fixture" };
            socket.emit("receive_message", a);
            socket.emit("receive_message", b);
            await until(() => page('document.querySelector("aside")?.innerText.includes("current info fixture")'), 150, "Info target delivery");
            // Returning to a conversation can retain a reading position. Scroll to the received rows before opening their menu.
            await page('(() => { const scroller = document.querySelector("[data-virtuoso-scroller]"); scroller.scrollTop = scroller.scrollHeight; return true; })()');
            await until(() => page(`Boolean(document.querySelector('[data-message-id="${b._id}"]'))`), 150, "Info targets visible");
            await openMenu(a._id, "Info");
            await until(() => pendingInfo.has(a._id), 150, "Info A pending");
            socket.emit("message_unsent", { conversationId, messageId: a._id });
            await until(() => page('!document.querySelector(\'[role="dialog"]\')'), 150, "Withdrawn info closed");
            await openMenu(b._id, "Info");
            await until(() => pendingInfo.has(b._id), 150, "Info B pending");
            pendingInfo.get(a._id)(a);
            await page("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
            assert.equal(await page('document.querySelector(\'[role="dialog"]\').innerText.includes("Loading info...")'), true);
            assert.equal(await page('document.querySelector(\'[role="dialog"]\').innerText.includes("obsolete info fixture")'), false);
            pendingInfo.get(b._id)(b);
            await until(() => page('document.querySelector(\'[role="dialog"]\')?.innerText.includes("current info fixture")'), 150, "Info B displayed");
            await page.mouse('document.querySelector(\'[role="dialog"] [data-slot="dialog-close"]\')', true);
            await until(() => page('!document.querySelector(\'[role="dialog"]\')'), 150, "Info B closed");
            console.log("Delayed Message Info withdrawal race passed");

            const snapshotOption = label => `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === "${label}")`;
            const snapshotCount = () => page(`new Promise((resolve, reject) => {
                const open = indexedDB.open("chatspark-offline");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const count = open.result.transaction("snapshots").objectStore("snapshots").count();
                    count.onsuccess = () => { open.result.close(); resolve(count.result); };
                    count.onerror = () => { open.result.close(); reject(count.error); };
                };
            })`);
            const save = async () => {
                const menu = 'document.querySelector("[aria-label=\\"Conversation options\\"]")';
                await until(() => page(`Boolean(${menu} && !${menu}.closest("[inert]") && !document.querySelector("[data-chat-recovery]"))`),
                    150, "Synchronized conversation options ready");
                await page.mouse(menu, true);
                await until(() => page(`Boolean(${snapshotOption("Save this chat for offline viewing")})`), 150, "Snapshot opt-in ready");
                await page.mouse(snapshotOption("Save this chat for offline viewing"), true);
                await until(async () => await snapshotCount() === 1, 150, "Snapshot saved");
            };
            const network = available => page(`
                Object.defineProperty(navigator, "onLine", { configurable: true, value: ${available} });
                window.dispatchEvent(new Event("${available ? "online" : "offline"}")); true
            `);
            const initialStorage = await page(`new Promise((resolve, reject) => {
                const open = indexedDB.open("chatspark-offline");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result; const tx = db.transaction(["outbox", "snapshots"]);
                    const outbox = tx.objectStore("outbox").count(); const snapshots = tx.objectStore("snapshots").count();
                    tx.oncomplete = () => { resolve({ version: db.version, outbox: outbox.result, snapshots: snapshots.result }); db.close(); };
                    tx.onerror = () => reject(tx.error);
                };
            })`);
            assert.deepEqual(initialStorage, { version: 3, outbox: 0, snapshots: 0 });
            await save();
            const stored = await page(`new Promise((resolve, reject) => {
                const open = indexedDB.open("chatspark-offline");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result;
                    const read = db.transaction("snapshots").objectStore("snapshots").getAll();
                    read.onsuccess = () => {
                        const [record] = read.result;
                        db.close();
                        resolve({ keys: Object.keys(record).sort(), encrypted: record.ciphertext instanceof ArrayBuffer,
                            containsText: new TextDecoder().decode(record.ciphertext).includes("history message 100") });
                    };
                };
            })`);
            assert.deepEqual(stored, { keys: ["accountId", "ciphertext", "id", "iv", "snapshotId", "transitionId"],
                encrypted: true, containsText: false });
            await page(`
                Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
                Object.defineProperty(document, "hidden", { configurable: true, value: true });
                document.dispatchEvent(new Event("visibilitychange"));
                true
            `);
            await until(async () => await snapshotCount() === 0, 150, "Private snapshot retired when hidden");
            await page(`
                delete document.visibilityState;
                delete document.hidden;
                document.dispatchEvent(new Event("visibilitychange"));
                true
            `);
            await save();
            assert.ok(outboxKeyCalls > 0, "The online worker attempted key provisioning");
            assert.equal(outboxKeySuccesses, 0);
            assert.equal(await page(`Boolean(document.querySelector('[aria-label="Message outbox"]'))`), false);
            outboxEnabled = true;
            await until(async () => {
                await page("dispatchEvent(new Event('focus')); true");
                return outboxKeySuccesses > 0;
            }, 150, "Outbox key provisioned after server configuration became available");
            await setDraft("draft survives reconnect");
            await page(`window.beforeRecoveryDraft = document.querySelector(${JSON.stringify(draft)}); true`);
            await network(false);
            await until(() => page('document.querySelector("main ul")?.innerText.includes("history message 100")'), 150, "Authorized snapshot shown offline");
            assert.equal(await page('document.querySelector("main")?.innerText.includes("may not reflect remote changes")'), true);
            assert.deepEqual(await page(`({
                sameComposer: beforeRecoveryDraft === document.querySelector(${JSON.stringify(draft)}),
                masked: Boolean(beforeRecoveryDraft.closest("[inert]")),
                visibility: getComputedStyle(beforeRecoveryDraft).visibility,
            })`), { sameComposer: true, masked: true, visibility: "hidden" });
            await until(() => page('Boolean(document.querySelector("#offline-outgoing-message"))'), 150, "Authorized offline outbox composer");
            await page(`(() => {
                const input = document.querySelector("#offline-outgoing-message");
                const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
                setter.call(input, "durable offline fixture message");
                input.dispatchEvent(new Event("input", { bubbles: true })); return true;
            })()`);
            await page.mouse('document.querySelector("[aria-label=\\"Message outbox\\"] button[type=\\"submit\\"]")', true);
            await until(() => page('document.querySelector("[aria-label=\\"Message outbox\\"]")?.innerText.includes("Queued")'), 150, "Message durably queued");
            const queued = await page(`new Promise((resolve, reject) => {
                const open = indexedDB.open("chatspark-offline");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result; const request = db.transaction("outbox").objectStore("outbox").getAll();
                    request.onsuccess = () => { const row = request.result.find(item => item.state === "queued"); db.close();
                        resolve({ ciphertext: row?.sealed?.ciphertext instanceof ArrayBuffer,
                            plaintext: row?.sealed && new TextDecoder().decode(row.sealed.ciphertext).includes("durable offline fixture message"),
                            issuance: row?.issuance, hasCredential: Object.keys(row ?? {}).some(key => /token|password|secret/i.test(key)) }); };
                };
            })`);
            assert.deepEqual(queued, { ciphertext: true, plaintext: false, issuance: identity.issuance, hasCredential: false });
            const recoveryBeforeDelivery = newestReads;
            holdNewest = true;
            await network(true);
            await until(() => newestReads > recoveryBeforeDelivery, 150, "Authorization refresh began before outbox replay");
            await until(() => page('Boolean(document.querySelector("[data-chat-recovery]"))'), 150,
                "Private chat remains hidden while delivery authorization refreshes");
            assert.equal(await page('Boolean(beforeRecoveryDraft.closest("[inert]"))'), true);
            assert.equal(outboxDeliveries.length, 0);
            releaseNewest?.();
            await until(() => outboxDeliveries.length === 1, 150, "Queued message replayed after reconnect");
            assert.equal(await page(`beforeRecoveryDraft === document.querySelector(${JSON.stringify(draft)})`), true);
            assert.equal(await page('beforeRecoveryDraft.value'), "draft survives reconnect");
            assert.equal(outboxDeliveries[0].content, "durable offline fixture message");
            assert.equal(typeof outboxDeliveries[0].clientMessageId, "string");
            await until(() => page('document.querySelector("[aria-label=\\"Message outbox\\"]")?.innerText.includes("Sent")'), 150, "Canonical confirmation marked sent");
            const sentEntry = await page(`new Promise((resolve, reject) => {
                const open = indexedDB.open("chatspark-offline"); open.onerror = () => reject(open.error);
                open.onsuccess = () => { const db = open.result; const request = db.transaction("outbox").objectStore("outbox").getAll();
                    request.onsuccess = () => { const row = request.result.find(item => item.state === "sent"); db.close();
                        resolve({ state: row?.state, sealed: row?.sealed }); }; };
            })`);
            assert.deepEqual(sentEntry, { state: "sent" });

            await network(false);
            const recoveryReads = newestReads;
            holdNewest = true;
            snapshotWithdrawn = true;
            const disconnectedSocket = socket;
            disconnectedSocket.disconnect(true);
            await network(true);
            await until(() => socket !== disconnectedSocket, 150, "A new polling connection after disconnect");
            await until(() => newestReads > recoveryReads, 150, "Server revalidation after offline");
            await until(() => page('Boolean(document.querySelector("[data-chat-recovery]"))'), 150,
                "Private chat remains hidden while synchronization is pending");
            assert.equal(await page('document.body.innerText.includes("history message 100")'), false);
            releaseNewest?.();
            await save();
            await network(false);
            await until(() => page('Boolean(document.querySelector("main ul"))'), 150, "Snapshot reopened before expiry");
            assert.equal(await page('document.querySelector("main ul").innerText.includes("history message 100")'), false);
            await page(`window.snapshotClock = performance.now.bind(performance);
                performance.now = () => window.snapshotClock() + 24 * 60 * 60 * 1000 + 1;
                dispatchEvent(new Event("focus")); true`);
            await until(() => page('document.querySelector("[data-chat-recovery]")?.innerText.includes("No offline snapshot is available.") && !document.querySelector("[data-chat-recovery] ul")'), 150, "Snapshot expired at 24 hours");
            await page("delete performance.now; true");
            await network(true);
            await save();
            await network(false);
            await until(() => page('Boolean(document.querySelector("main ul"))'), 150, "Snapshot shown before cross-tab invalidation");
            await page(`(() => {
                const key = "chatspark.offline.snapshot-revision";
                localStorage.setItem(key, crypto.randomUUID());
                dispatchEvent(new StorageEvent("storage", { key })); return true;
            })()`);
            await until(() => page('document.querySelector("[data-chat-recovery]")?.innerText.includes("No offline snapshot is available.") && !document.querySelector("[data-chat-recovery] ul")'), 150, "Cross-tab mutation hid snapshot");
            await network(true);
            await save();
            await network(false);
            await until(() => page('Boolean(document.querySelector("[data-chat-recovery] ul"))'), 150, "Snapshot shown before access denial");
            snapshotAccessRevoked = true;
            await network(true);
            await until(() => page(`document.querySelector("aside") && !document.querySelector('[data-conversation="${conversationId}"]')`),
                150, "Revoked conversation removed on reconnect");
            assert.equal(await page('Boolean(document.querySelector("[data-chat-recovery] ul"))'), false);
            const remainingConversation = `document.querySelector('[data-conversation="${otherConversationId}"]')`;
            try {
                await until(() => page(`Boolean(${remainingConversation} &&
                    getComputedStyle(${remainingConversation}).visibility === "visible" && !${remainingConversation}.closest("[inert]"))`),
                    150, "Authorized conversation is visible after the revoked selection clears");
            } catch (error) {
                console.log("Revocation diagnostic", await page(`({
                    panel: document.querySelector("[data-chat-recovery]")?.innerText,
                    header: document.querySelector("main header")?.textContent,
                    sidebarHidden: getComputedStyle(document.querySelector("aside")).visibility,
                    remaining: Boolean(${remainingConversation}),
                    masked: Boolean(document.querySelector("[data-chat-masked]")),
                })`));
                throw error;
            }
            await page.mouse(remainingConversation, true);
            await save();
            await network(false);
            await until(() => page('document.querySelector("main ul")?.innerText.includes("Other conversation")'), 150, "Snapshot shown before session denial");
            await page(`(() => {
                const key = "chatspark.session.v1.deny." + crypto.randomUUID();
                localStorage.setItem(key, "${transitionId}");
                dispatchEvent(new StorageEvent("storage", { key })); return true;
            })()`);
            await until(() => page('!document.querySelector("[data-private-root]") && !document.body.innerText.includes("Other conversation")'),
                150, "Durable session denial concealed the snapshot");
            await page(`localStorage.removeItem(Object.keys(localStorage).find(key => key.startsWith("chatspark.session.v1.deny."))); true`);
        }

        console.log(`History run ${run}: withdrawal, optimistic confirmation and composer assertions completed`);
    });
});
