// Run explicitly with CHROME_PATH pointing to an installed Chromium executable.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
        async tab(url) {
            const { targetId } = await call("Target.createTarget", { url, newWindow: true });
            const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
            const evaluate = async expression => {
                const result = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
                if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
                return result.result.value;
            };
            await until(() => evaluate("Boolean(window.session)"));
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

async function until(check) {
    for (let n = 0; n < 100; n++) {
        if (await check()) return;
        await delay(75);
    }
    assert.fail("Browser condition did not become true");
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

