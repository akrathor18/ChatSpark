import assert from "node:assert/strict";
import { test } from "node:test";
import { Types } from "mongoose";
import { requireApiProxy } from "../dist/middlewares/apiProxy.middleware.js";
import { SocketTicket } from "../dist/models/socketTicket.model.js";
import { issueSocketTicket, redeemSocketTicket, socketOriginAllowed } from "../dist/services/socketTicket.service.js";

const secret = "fixture-proxy-secret-with-sufficient-length";
const origin = "https://app.example.test";

test("private backend gateway boundary requires a dedicated secret before using asserted IP", t => {
    t.mock.method(process, "emitWarning", () => {});
    process.env.API_PROXY_SECRET = secret;
    t.after(() => { delete process.env.API_PROXY_SECRET; });
    for (const [supplied, ip, status] of [
        [undefined, "192.0.2.1", 401], ["invalid", "192.0.2.1", 401],
        [secret, "192.0.2.1, 192.0.2.2", 400], [secret, "192.0.2.1", 200],
    ]) {
        const req = { ip: "198.51.100.1", get: name => name.endsWith("-IP") ? ip : supplied };
        const res = { code: 200, set() {}, status(code) { this.code = code; return this; }, json() {} };
        let advanced = false;
        requireApiProxy(req, res, () => { advanced = true; });
        assert.equal(res.code, status);
        assert.equal(advanced, status === 200);
        assert.equal(req.ip, advanced ? ip : "198.51.100.1");
    }
});

test("socket tickets are random, hash-only, capped by session expiry, origin bound and atomic", async t => {
    process.env.CLIENT_URL = origin;
    t.after(() => { delete process.env.CLIENT_URL; });
    const id = new Types.ObjectId().toString();
    const originMismatch = "https://other.example.test";
    const rows = new Map();
    t.mock.method(SocketTicket, "init", async () => SocketTicket);
    t.mock.method(SocketTicket, "create", async row => rows.set(row.hash, row));
    const consume = t.mock.method(SocketTicket, "findOneAndDelete", async filter => {
        const row = rows.get(filter.hash);
        if (!row || row.origin !== filter.origin || row.expiresAt <= filter.expiresAt.$gt || !(row.sessionExpiresAt > filter.sessionExpiresAt.$gt)) return null;
        rows.delete(filter.hash);
        return row;
    });

    const now = Date.now();
    t.mock.method(Date, "now", () => now);
    await assert.rejects(issueSocketTicket(id, now - 1000, origin), { statusCode: 401 });
    await assert.rejects(issueSocketTicket(id, now + 1000, originMismatch), { statusCode: 403 });
    assert.equal(socketOriginAllowed(undefined), false);
    assert.equal(socketOriginAllowed(originMismatch), false);
    const ticket = await issueSocketTicket(id, now + 15_000, origin);
    const other = await issueSocketTicket(id, now + 90_000, origin);
    assert.match(ticket, /^[\w-]{43}$/);
    assert.notEqual(ticket, other);
    assert.deepEqual([...rows.values()].map(row => +row.expiresAt), [now + 15_000, now + 30_000]);
    assert.ok(!JSON.stringify([...rows]).includes(ticket));
    await assert.rejects(redeemSocketTicket(ticket, originMismatch), { statusCode: 401 });
    await assert.rejects(redeemSocketTicket(undefined, origin), { statusCode: 401 });
    assert.equal(consume.mock.callCount(), 0);
    const results = await Promise.allSettled([redeemSocketTicket(ticket, origin), redeemSocketTicket(ticket, origin)]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    await assert.rejects(redeemSocketTicket(ticket, origin), { statusCode: 401 });
    [...rows.values()][0].expiresAt = new Date(0);
    await assert.rejects(redeemSocketTicket(other, origin), { statusCode: 401 });
});

test("Socket.IO polling, WebSocket and upgrade use one ticket per connection", async t => {
    const { createServer } = await import("node:http");
    const { createRequire } = await import("node:module");
    const { once } = await import("node:events");
    const { Server } = await import("socket.io");
    const { User } = await import("../dist/models/user.model.js");
    const { initSocket } = await import("../dist/socket/index.js");
    const { io: connect } = createRequire(new URL("../../client/package.json", import.meta.url))("socket.io-client");

    process.env.CLIENT_URL = origin;
    t.after(() => { delete process.env.CLIENT_URL; });

    let redemptions = 0;
    let deadline = Date.now() + 180_000;
    const outstanding = new Set();
    const userId = new Types.ObjectId();
    t.mock.method(SocketTicket, "findOneAndDelete", async ({ hash }) => {
        redemptions++;
        if (outstanding.has(hash)) return null;
        outstanding.add(hash);
        return { userId, sessionExpiresAt: new Date(deadline) };
    });
    t.mock.method(User, "exists", async () => ({ _id: userId }));

    const http = createServer();
    const io = new Server(http, {
        allowRequest: (req, done) => done(null, socketOriginAllowed(req.headers.origin)),
    });
    initSocket(io);
    t.after(async () => { await io.close(); });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const url = `http://127.0.0.1:${http.address().port}`;
    let requests = 0;

    for (const transports of [["polling"], ["websocket"], ["polling", "websocket"]]) {
        const socket = connect(url, {
            autoConnect: false, forceNew: true, reconnection: true, reconnectionDelay: 10, timeout: 3000, transports,
            extraHeaders: { Origin: origin },
            auth(callback) {
                requests++;
                callback({ ticket: String(requests).padStart(43, "a") });
            },
        });
        try {
            const connected = once(socket, "connect", { signal: AbortSignal.timeout(5000) });
            socket.connect();
            const upgrade = transports.length > 1
                ? once(socket.io.engine, "upgrade", { signal: AbortSignal.timeout(5000) })
                : null;
            await connected;
            if (upgrade) assert.equal((await upgrade)[0].name, "websocket");
            assert.equal(redemptions, requests);
            if (transports[0] === "polling" && transports.length === 1) {
                const beforeReconnect = requests;
                const reconnected = once(socket, "connect", { signal: AbortSignal.timeout(5000) });
                socket.io.engine.close();
                await reconnected;
                assert.equal(requests, beforeReconnect + 1);
                assert.equal(redemptions, requests);
            }
        } finally { socket.disconnect(); }
    }
    assert.equal(requests, 4);
    assert.equal(redemptions, 4);

    const expiring = connect(url, {
        autoConnect: false, forceNew: true, reconnection: false, transports: ["websocket"],
        extraHeaders: { Origin: origin },
        auth: callback => callback({ ticket: "e".repeat(43) }),
    });
    try {
        deadline = Date.now() + 1500;
        const expired = once(expiring, "session_expired", { signal: AbortSignal.timeout(5500) });
        const disconnected = once(expiring, "disconnect", { signal: AbortSignal.timeout(5500) });
        expiring.connect();
        await expired;
        const [reason] = await disconnected;
        assert.equal(reason, "io server disconnect");
    } finally { expiring.disconnect(); }
});
