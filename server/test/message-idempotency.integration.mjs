import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import mongoose, { mongo, Types } from "mongoose";
import { Server } from "socket.io";
import { Conversation } from "../dist/models/conversations.model.js";
import { ConversationMember } from "../dist/models/conversationMembers.model.js";
import { Message, messageSubmissionIndex } from "../dist/models/message.model.js";
import { createMessage, getConversationMessages } from "../dist/services/message.service.js";
import { provisionOutboxKey, retireOutboxSession } from "../dist/services/outboxSession.service.js";
import { issueSocketTicket } from "../dist/services/socketTicket.service.js";

const { io: connectSocket } = createRequire(new URL("../../client/package.json", import.meta.url))("socket.io-client");

test("a disposable MongoDB replica set serializes keyed sends and rolls back a failed summary", {
    timeout: 90_000,
    skip: !process.env.CHATSPARK_TEST_MONGOD,
}, async t => {
    const parent = resolve(tmpdir());
    const directory = await mkdtemp(join(parent, "chatspark-mongo-"));
    const reserve = createServer().listen(0, "127.0.0.1");
    await once(reserve, "listening");
    const { port } = reserve.address();
    await new Promise((done, reject) => reserve.close(error => error ? reject(error) : done()));
    const replicaSet = "chatspark_fixture";
    const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`;
    const logPath = join(directory, "mongod.log");
    const child = spawn(process.env.CHATSPARK_TEST_MONGOD, [
        "--dbpath", directory, "--bind_ip", "127.0.0.1", "--port", String(port),
        "--replSet", replicaSet, "--setParameter", "enableTestCommands=1",
        "--setParameter", "diagnosticDataCollectionEnabled=false",
        "--logpath", logPath,
    ], { windowsHide: true, stdio: "ignore" });
    const closed = new Promise(resolveClose => child.once("close", resolveClose));
    const adminClient = new mongo.MongoClient(uri, { serverSelectionTimeoutMS: 300 });
    let stage = "start";
    let io;
    const disconnects = [];
    t.after(async () => {
        try {
            await io?.close();
            await Promise.all(disconnects);
        } finally {
            await mongoose.disconnect();
        }
        await adminClient.close();
        if (stage !== "complete") {
            const log = await readFile(logPath, "utf8").catch(() => "");
            const entries = log.trim().split("\n").flatMap(line => {
                try {
                    const entry = JSON.parse(line);
                    return entry.s === "F" || entry.s === "E" ? [entry] : [];
                } catch { return []; }
            });
            t.diagnostic(`MongoDB fixture stopped during ${stage}. ${JSON.stringify(entries.slice(-4))}`);
        }
        if (child.exitCode === null) child.kill();
        await closed;
        if (dirname(resolve(directory)) === parent) await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    });
    await once(child, "spawn");
    const admin = adminClient.db("admin");
    async function waitFor(check) {
        const deadline = Date.now() + 25_000;
        let lastError;
        while (Date.now() < deadline && child.exitCode === null) {
            try { if (await check()) return; }
            catch (error) { lastError = error; }
            await delay(100);
        }
        const log = await readFile(logPath, "utf8").catch(() => "");
        const tail = log.trim().split("\n").slice(-4).join("\n");
        throw new Error(`Disposable MongoDB readiness failed (${lastError?.message ?? "process exited"}).\n${tail}`,
            { cause: lastError });
    }
    await waitFor(async () => {
        await adminClient.connect();
        const { parsed } = await admin.command({ getCmdLineOpts: 1 });
        assert.equal(resolve(parsed.storage.dbPath), directory);
        assert.equal(parsed.replication.replSetName ?? parsed.replication.replSet, replicaSet);
        return true;
    });
    stage = "initialize replica set";
    try {
        await admin.command({ replSetInitiate: {
            _id: replicaSet, members: [{ _id: 0, host: `127.0.0.1:${port}` }],
        } });
    } catch (error) {
        if (!(error instanceof mongo.MongoNetworkError)) throw error;
    }
    await waitFor(async () => {
        await adminClient.connect();
        return (await admin.command({ hello: 1 })).isWritablePrimary;
    });
    stage = "connect driver";
    await mongoose.connect(uri + "&replicaSet=" + replicaSet, {
        dbName: "chatspark_idempotency_fixture", autoIndex: false,
    });
    process.env.MESSAGE_ENCRYPTION_KEY = "24".repeat(32);

    stage = "seed test records";
    process.env.JWT_SECRET = "disposable-fixture-signing-secret";
    process.env.CLIENT_URL = "http://127.0.0.1";
    const { loginUser, registerUser } = await import("../dist/services/auth.service.js");
    const { verifyToken } = await import("../dist/utils/jwt.js");
    const { initSocket } = await import("../dist/socket/index.js");
    const password = "Local-fixture-password-123";
    async function login(label) {
        const email = label + "@example.test";
        await registerUser(email, password, label, crypto.randomUUID());
        const transitionId = crypto.randomUUID();
        const { user, token } = await loginUser(email, password, transitionId);
        const claims = verifyToken(token);
        assert.equal(claims.id, String(user._id));
        assert.equal(claims.transitionId, transitionId);
        return { id: user._id, accountId: claims.id, issuance: claims.jti, transitionId, expiresAt: claims.exp * 1000 };
    }
    const [first, second] = await Promise.all([login("sender"), login("recipient")]);
    const { id: sender } = first, { id: recipient } = second;
    const conversationId = new Types.ObjectId();
    await Conversation.collection.insertOne({
        _id: conversationId, deletedFor: [{ user: recipient, deletedAt: new Date() }],
    });
    await ConversationMember.collection.insertMany([sender, recipient].map(userId => ({ conversationId, userId })));
    const submission = {
        conversationId: String(conversationId), senderId: String(sender), content: "integration fixture",
        clientMessageId: crypto.randomUUID(),
    };
    await Message.createCollection();
    io = new Server(0, { transports: ["websocket"] });
    initSocket(io);
    io.on("connection", client => {
        // Socket.IO closes the transport before asynchronous disconnect listeners finish writing.
        const listeners = client.listeners("disconnect");
        const done = Promise.withResolvers();
        disconnects.push(done.promise);
        client.removeAllListeners("disconnect");
        client.once("disconnect", (...args) => {
            Promise.all(listeners.map(listener => listener.apply(client, args))).then(done.resolve, done.reject);
        });
    });
    async function openSocket(account) {
        const origin = process.env.CLIENT_URL;
        const ticket = await issueSocketTicket(String(account.id), account.expiresAt, origin);
        const socket = connectSocket("http://127.0.0.1:" + io.httpServer.address().port, {
            autoConnect: false, transports: ["websocket"], extraHeaders: { Origin: origin }, auth: { ticket },
        });
        t.after(() => socket.disconnect());
        const connected = once(socket, "connect", { signal: AbortSignal.timeout(5000) });
        socket.connect();
        await connected;
        assert.deepEqual(await socket.timeout(3000).emitWithAck("register_user"), { ok: true });
        return socket;
    }
    const socket = await openSocket(first);
    async function send(event, payload) {
        const response = once(socket, event, { signal: AbortSignal.timeout(5000) });
        socket.emit("send_message", { ...payload, tempId: "fixture-send" });
        return (await response)[0];
    }
    const seedLegacy = () => Message.collection.insertMany([{ conversationId, senderId: sender }, { conversationId, senderId: sender }]);
    const prefill = process.env.CHATSPARK_TEST_MONGO_PREFILL === "1";
    if (prefill) await seedLegacy();
    stage = "check missing index";
    await assert.rejects(createMessage(submission), { statusCode: 503, code: "MESSAGE_INDEX_UNAVAILABLE" });
    assert.equal((await send("message_failed", submission)).code, "MESSAGE_INDEX_UNAVAILABLE");
    assert.equal(await Message.countDocuments({ clientMessageId: submission.clientMessageId }), 0);
    stage = "install partial index";
    const { key, ...options } = messageSubmissionIndex;
    await Message.collection.createIndex(key, { ...options, unique: true });
    if (!prefill) await seedLegacy();

    stage = "race duplicate inserts";
    const racing = await Promise.all(Array.from({ length: 6 }, () => createMessage(submission)));
    const canonicalId = racing[0].message.id;
    assert.ok(racing.every(result => result.message.id === canonicalId));
    assert.equal(racing.filter(result => !result.duplicate).length, 1);
    assert.equal(racing.filter(result => result.restoredChat).length, 1);
    assert.equal(await Message.countDocuments({ clientMessageId: submission.clientMessageId }), 1);
    assert.equal(String((await Conversation.findById(conversationId)).lastMessageId), canonicalId);
    await assert.rejects(createMessage({ ...submission, content: "changed" }), { statusCode: 409 });

    stage = "force summary failure";
    const retryable = { ...submission, clientMessageId: crypto.randomUUID() };
    await admin.command({
        configureFailPoint: "failCommand", mode: { times: 1 },
        data: { failCommands: ["findAndModify"], errorCode: 2 },
    });
    await assert.rejects(createMessage(retryable), { code: 2 });
    assert.equal(await Message.countDocuments({ clientMessageId: retryable.clientMessageId }), 0);
    assert.equal(String((await Conversation.findById(conversationId)).lastMessageId), canonicalId);
    const successfulRetry = await createMessage(retryable);
    assert.equal(successfulRetry.duplicate, false);
    assert.equal(String((await Conversation.findById(conversationId)).lastMessageId), successfulRetry.message.id);

    stage = "confirm a persisted socket send";
    const socketSubmission = { ...submission, clientMessageId: crypto.randomUUID() };
    const peerSocket = await openSocket(second);
    for (const client of [socket, peerSocket]) {
        assert.deepEqual(await client.timeout(3000).emitWithAck("set_active_conversation", { conversationId: String(conversationId) }),
            { ok: true, conversationId: String(conversationId), canSend: true });
    }
    const receivedByPeer = once(peerSocket, "receive_message", { signal: AbortSignal.timeout(5000) });
    const confirmed = await send("receive_message", socketSubmission);
    assert.equal((await receivedByPeer)[0]._id, confirmed._id);
    assert.equal(String((await Conversation.findById(conversationId)).lastMessageId), confirmed._id);
    const receivedBySender = once(socket, "receive_message", { signal: AbortSignal.timeout(5000) });
    peerSocket.emit("send_message", { ...socketSubmission, clientMessageId: crypto.randomUUID(), content: "fixture reply" });
    assert.equal((await receivedBySender)[0].content, "fixture reply");
    const history = await getConversationMessages(String(conversationId), String(recipient));
    assert.ok(history.some(row => String(row._id) === confirmed._id && row.content === socketSubmission.content));
    const persisted = await Message.findOne({ clientMessageId: socketSubmission.clientMessageId }).lean();
    assert.equal(confirmed._id, String(persisted._id));
    assert.equal(confirmed.tempId, "fixture-send");
    assert.equal(confirmed.content, socketSubmission.content);
    assert.notEqual(persisted.content, socketSubmission.content);
    assert.equal((await send("message_confirmed", socketSubmission))._id, confirmed._id);
    assert.equal(await Message.countDocuments({ clientMessageId: socketSubmission.clientMessageId }), 1);
    stage = "persist replay once for a provisioned outbox";
    process.env.OUTBOX_KEY_SECRET = "42".repeat(32);
    await provisionOutboxKey(first);
    const replay = { ...submission, outbox: first, clientMessageId: crypto.randomUUID() };
    const firstReplay = await createMessage(replay);
    const secondReplay = await createMessage(replay);
    assert.equal(firstReplay.duplicate, false);
    assert.equal(secondReplay.duplicate, true);
    assert.equal(secondReplay.message.id, firstReplay.message.id);
    assert.equal(await Message.countDocuments({ clientMessageId: replay.clientMessageId }), 1);
    await retireOutboxSession(first);
    await assert.rejects(createMessage(replay), { statusCode: 403, code: "OUTBOX_SESSION_UNAVAILABLE" });
    stage = "complete";
});
