import assert from "node:assert/strict";
import { test } from "node:test";
import jwt from "jsonwebtoken";
import mongoose, { Types } from "mongoose";

process.env.JWT_SECRET = "fixture-session-signing-key-only";
process.env.BREVO_API_KEY = "fixture-mail-key-only";
const secret = "fixture-oauth-exchange-key-for-local-tests";
const transitionId = crypto.randomUUID();
const issuance = crypto.randomUUID();
const oauthIdentity = { transitionId,
    provider: "google", providerAccountId: "google_fixture_101",
    email: "person@example.test", emailVerified: true, name: "Fixture Person",
};

const { User } = await import("../dist/models/user.model.js");
const { ConversationMember } = await import("../dist/models/conversationMembers.model.js");
const { SocketTicket } = await import("../dist/models/socketTicket.model.js");
const { Message } = await import("../dist/models/message.model.js");
const { register, login, oauthLogin } = await import("../dist/controllers/auth.controller.js");
const { oauthLoginService } = await import("../dist/services/auth.service.js");
const { deleteAccount } = await import("../dist/services/user.service.js");
const { default: authMiddleware } = await import("../dist/middlewares/auth.middleware.js");
const { default: authRoutes } = await import("../dist/routes/auth.routes.js");
const { initSocket } = await import("../dist/socket/index.js");
const { disconnectAccountSockets } = await import("../dist/socket/accountSockets.js");
const { toAccountDto, toConversationParticipant, toPublicProfile, toUserSummary } =
    await import("../dist/utils/userDto.js");

function response() {
    return {
        locals: {}, statusCode: 200, cookies: [], setHeader() {},
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = JSON.parse(JSON.stringify(body)); return this; },
        cookie(...args) { this.cookies.push(args); return this; },
    };
}

function fixture(t, initial = []) {
    const rows = [...initial];
    t.mock.method(User, "init", async () => User);
    t.mock.method(User.collection, "findOne", async (filter, options) => {
        const row = rows.find(candidate => Object.entries(filter).every(([key, value]) => (
            key === "email" && options?.collation
                ? candidate.email.toLowerCase() === value.toLowerCase()
                : String(candidate[key]) === String(value)
        )));
        return row ? { ...row } : null;
    });
    t.mock.method(User.collection, "insertOne", async row => {
        if (rows.some(candidate => candidate.email === row.email || (
            row.providerAccountId && candidate.provider === row.provider &&
            candidate.providerAccountId === row.providerAccountId
        ))) {
            throw Object.assign(new Error("fixture duplicate"), { code: 11000 });
        }
        rows.push(row);
        return { acknowledged: true, insertedId: row._id };
    });
    return rows;
}

test("credentials registration and login use password verification and safe responses", async t => {
    const rows = fixture(t);
    const registered = response();
    await register({ body: { transitionId, email: "Person@Example.test", name: "Person", password: "fixture password" } }, registered);
    assert.equal(registered.statusCode, 201);
    assert.ok(registered.body.token);
    assert.equal(registered.cookies.length, 0);
    assert.notEqual(rows[0].password, "fixture password");
    assert.ok(rows[0].password);
    rows[0].resetPasswordToken = "fixture-hash";
    rows[0].resetPasswordExpires = new Date();
    const loggedIn = response();
    await login({ body: { transitionId, email: "Person@Example.test", password: "fixture password" } }, loggedIn);
    assert.equal(loggedIn.statusCode, 200);
    assert.notEqual(jwt.decode(loggedIn.body.token).jti, jwt.decode(registered.body.token).jti);
    assert.equal(loggedIn.body.user._id, registered.body.user._id);
    for (const key of ["password", "resetPasswordToken", "resetPasswordExpires", "providerAccountId"]) {
        assert.ok(!Object.hasOwn(loggedIn.body.user, key));
        assert.ok(!Object.hasOwn(registered.body.user, key));
    }
    const denied = response();
    await login({ body: { transitionId, email: "Person@Example.test", password: "wrong fixture password" } }, denied);
    assert.equal(denied.statusCode, 400);
    assert.equal(denied.body.message, "Invalid email or password");
    assert.equal(denied.cookies.length, 0);
});

test("OAuth route authenticates the trusted caller before identity processing", t => {
    const previous = process.env.OAUTH_EXCHANGE_SECRET;
    t.after(() => {
        if (previous === undefined) delete process.env.OAUTH_EXCHANGE_SECRET;
        else process.env.OAUTH_EXCHANGE_SECRET = previous;
    });
    const route = authRoutes.stack.find(layer => layer.route?.path === "/oauth").route;
    const guard = route.stack[0].handle;
    for (const [configured, supplied] of [
        [undefined, secret], ["too-short", "too-short"], [secret, undefined], [secret, "fixture-wrong-secret"],
    ]) {
        if (configured === undefined) delete process.env.OAUTH_EXCHANGE_SECRET;
        else process.env.OAUTH_EXCHANGE_SECRET = configured;
        const res = response();
        guard({ get: () => supplied, get body() { assert.fail("identity body accessed"); } }, res,
            () => assert.fail("unauthenticated exchange advanced"));
        assert.equal(res.statusCode, 401);
        assert.deepEqual(res.body, { message: "Unauthorized" });
    }
    process.env.OAUTH_EXCHANGE_SECRET = secret;
    let accepted = false;
    guard({ get: name => name.endsWith("-IP") ? "192.0.2.1" : secret }, response(), () => { accepted = true; });
    assert.ok(accepted);
});

test("provider exchange validates claims, isolates bindings, and denies email linking", async t => {
    const legacy = { _id: new Types.ObjectId(), provider: "google", email: "Legacy@example.test", name: "Legacy" };
    const local = { _id: new Types.ObjectId(), provider: "local", email: "local@example.test", name: "Local" };
    const rows = fixture(t, [legacy, local]);
    for (const claims of [
        null, { ...oauthIdentity, provider: "other" }, { ...oauthIdentity, providerAccountId: {} },
        { ...oauthIdentity, provider: "github", providerAccountId: "invalid" },
        { ...oauthIdentity, emailVerified: false }, { ...oauthIdentity, email: "invalid" },
    ]) {
        await assert.rejects(oauthLoginService(claims), { statusCode: 400 });
    }
    assert.equal(User.collection.findOne.mock.callCount(), 0);

    for (const email of [legacy.email.toLowerCase(), local.email]) {
        await assert.rejects(oauthLoginService({ ...oauthIdentity, email }), { statusCode: 409 });
    }
    assert.equal(rows.length, 2);
    assert.equal(legacy.providerAccountId, undefined);
    assert.equal(local.providerAccountId, undefined);

    const google = await oauthLoginService(oauthIdentity);
    const github = await oauthLoginService({
        ...oauthIdentity, provider: "github", providerAccountId: "1234", email: "github@example.test",
    });
    assert.notEqual(String(google.user._id), String(github.user._id));
    await assert.rejects(oauthLoginService({
        ...oauthIdentity, provider: "github", providerAccountId: "5678",
    }), { statusCode: 409 });
    const returned = await oauthLoginService({ ...oauthIdentity, email: local.email });
    assert.equal(String(returned.user._id), String(google.user._id));
    assert.equal(returned.user.email, oauthIdentity.email);
    assert.equal(local.providerAccountId, undefined);
});

test("concurrent enrollment converges on the unique provider binding", async t => {
    const rows = fixture(t);
    const [a, b] = await Promise.all([
        oauthLoginService(oauthIdentity),
        oauthLoginService({ ...oauthIdentity, email: "changed@example.test" }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(String(a.user._id), String(b.user._id));
    assert.equal(User.collection.insertOne.mock.callCount(), 2);
    const [, options] = User.schema.indexes().find(([keys]) => keys.providerAccountId === 1);
    assert.equal(options.unique, true);
    assert.deepEqual(options.partialFilterExpression, { providerAccountId: { $type: "string" } });
});

test("duplicate email enrollment for a different provider identity returns a conflict", async t => {
    const rows = fixture(t);
    const results = await Promise.allSettled([
        oauthLoginService(oauthIdentity),
        oauthLoginService({ ...oauthIdentity, provider: "github", providerAccountId: "1234" }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.find(result => result.status === "rejected").reason.statusCode, 409);
});

test("Google OAuth conflicts log only an allowlisted reason and share a generic client response", async t => {
    const legacy = { ...oauthIdentity, _id: new Types.ObjectId(), providerAccountId: undefined };
    const rows = fixture(t, [legacy]);
    const warning = t.mock.method(console, "warn", () => {});
    const request = { body: { ...oauthIdentity, token: "fixture-token", cookie: "fixture-cookie", secret } };
    const existing = response();
    await oauthLogin(request, existing);
    rows.length = 0;
    t.mock.method(User.collection, "insertOne", async () => {
        throw Object.assign(new Error(JSON.stringify(request.body)), { code: 11000 });
    });
    const duplicate = response();
    await oauthLogin(request, duplicate);
    for (const res of [existing, duplicate]) {
        assert.equal(res.statusCode, 409);
        assert.deepEqual(res.body, {
            message: "This sign-in could not be completed. Use your original sign-in method or contact support.",
        });
        assert.deepEqual(res.cookies, []);
    }
    assert.deepEqual(warning.mock.calls.map(call => call.arguments), [
        ["OAuth exchange conflict", { provider: "google", code: "EMAIL_CONFLICT" }],
        ["OAuth exchange conflict", { provider: "google", code: "DUPLICATE_KEY_CONFLICT" }],
    ]);
});

test("account, public and participant DTOs explicitly filter nested and top-level fields", () => {
    const user = {
        _id: new Types.ObjectId(), username: "person", name: "Person", email: "person@example.test",
        avatar: "fixture-avatar", bio: "fixture", isOnline: true,
        providerAccountId: "fixture-binding", password: "fixture-password-hash",
        resetPasswordToken: "fixture-reset-hash", resetPasswordExpires: new Date(),
        privacySettings: { showOnlineStatus: true, readReceipts: false, hidden: "fixture" },
        notificationSettings: { notifications: false, emailNotifications: true, hidden: "fixture" },
    };
    const account = toAccountDto(user);
    const publicProfile = toPublicProfile(user);
    const summary = toUserSummary(user);
    const participant = toConversationParticipant(user);
    assert.deepEqual(account.privacySettings, { showOnlineStatus: true, readReceipts: false });
    assert.deepEqual(account.notificationSettings, { notifications: false, emailNotifications: true });
    assert.deepEqual(publicProfile.privacySettings, { showOnlineStatus: true });
    assert.ok(!Object.hasOwn(publicProfile, "email"));
    assert.ok(!Object.hasOwn(summary, "email"));
    assert.equal(participant.email, user.email);
    for (const dto of [account, publicProfile, summary, participant]) {
        for (const field of ["providerAccountId", "password", "resetPasswordToken", "resetPasswordExpires"]) {
            assert.ok(!Object.hasOwn(dto, field));
        }
    }
});

test("public presence only exposes timestamps and online state for opted-in profiles", () => {
    const lastSeen = new Date();
    for (const permission of [true, false, undefined]) {
        const dto = toPublicProfile({ isOnline: true, lastSeen, privacySettings: permission === undefined ? undefined : { showOnlineStatus: permission } });
        assert.equal(dto.lastSeen, permission === true ? lastSeen : undefined);
        assert.equal(dto.isOnline, permission === true);
    }
});

const tokenFor = id => jwt.sign({ id, jti: issuance, transitionId }, process.env.JWT_SECRET, { expiresIn: "7d" });

test("REST verifies JWT claims before querying and distinguishes deleted users from database failure", async t => {
    const id = new Types.ObjectId();
    const lookup = t.mock.method(User.collection, "findOne", async () => ({ _id: id }));
    const req = { cookies: { token: tokenFor(String(id)) }, get: name => name.endsWith("Issuance") ? issuance : String(id) };
    const success = response();
    let passed = false;
    await authMiddleware(req, success, () => { passed = true; });
    assert.ok(passed);
    assert.deepEqual(req.user, { id: String(id) });

    for (const [expected, code, status] of [
        [undefined, "EXPECTED_ACCOUNT_REQUIRED", 400],
        ["abcdefabcdefabcdefabcdef", "ACCOUNT_MISMATCH", 409],
    ]) {
        const denied = response();
        await authMiddleware({ ...req, get: () => expected }, denied, () => assert.fail("unexpected authorization"));
        assert.equal(denied.statusCode, status);
        assert.equal(denied.body.code, code);
    }

    const staleIssuance = response();
    await authMiddleware({ ...req, get: name => name.endsWith("Issuance") ? crypto.randomUUID() : String(id) },
        staleIssuance, () => assert.fail("same-account stale issuance admitted"));
    assert.equal(staleIssuance.body.code, "ISSUANCE_MISMATCH");
    const malformed = response();
    await authMiddleware({ cookies: { token: tokenFor("invalid-id") } }, malformed, () => assert.fail());
    assert.equal(malformed.statusCode, 403);
    assert.equal(lookup.mock.callCount(), 4);

    lookup.mock.mockImplementation(async () => null);
    const deleted = response();
    await authMiddleware(req, deleted, () => assert.fail());
    assert.equal(deleted.statusCode, 401);
    assert.deepEqual(deleted.body, { message: "Unauthorized", code: "AUTH_ACCOUNT_DELETED" });

    lookup.mock.mockImplementation(async () => { throw new Error("fixture-sensitive database metadata"); });
    const reported = t.mock.method(console, "error", () => {});
    const unavailable = response();
    await authMiddleware(req, unavailable, () => assert.fail());
    assert.equal(unavailable.statusCode, 503);
    assert.deepEqual(reported.mock.calls.map(call => call.arguments), [["Account authentication lookup failed"]]);
});

test("socket authentication checks existence before and after joining the deletion room", async t => {
    let authenticate;
    initSocket({ use: handler => { authenticate = handler; }, on() {} });
    const id = new Types.ObjectId();
    const lookup = t.mock.method(User.collection, "findOne", async () => ({ _id: id }));
    const rooms = new Set();
    const previousOrigin = process.env.CLIENT_URL;
    process.env.CLIENT_URL = "https://fixture.example.test";
    t.after(() => {
        if (previousOrigin === undefined) delete process.env.CLIENT_URL;
        else process.env.CLIENT_URL = previousOrigin;
    });
    t.mock.method(SocketTicket, "findOneAndDelete", async () => ({ userId: id, sessionExpiresAt: new Date(Date.now() + 60_000) }));
    const socket = {
        handshake: { headers: { origin: process.env.CLIENT_URL }, auth: { ticket: "a".repeat(43) } },
        data: {}, join: room => rooms.add(room), leave: room => rooms.delete(room),
    };
    let outcome;
    const next = error => { outcome = error; };
    await authenticate(socket, next);
    assert.equal(outcome, undefined);
    assert.equal(socket.data.userId, String(id));
    assert.ok(rooms.has(`account:${id}`));
    assert.equal(lookup.mock.callCount(), 2);

    rooms.clear();
    lookup.mock.mockImplementation(async () => null);
    await authenticate(socket, next);
    assert.equal(outcome.message, "Unauthorized");
    assert.equal(rooms.size, 0);

    let reads = 0;
    lookup.mock.mockImplementation(async () => ++reads === 1 ? { _id: id } : null);
    await authenticate(socket, next);
    assert.equal(outcome.message, "Unauthorized");
    assert.equal(rooms.size, 0);

    const logged = t.mock.method(console, "error", () => {});
    lookup.mock.mockImplementation(async () => { throw new Error("fixture-sensitive cookie"); });
    await authenticate(socket, next);
    assert.equal(outcome.message, "Authentication service unavailable");
    assert.deepEqual(logged.mock.calls.map(call => call.arguments), [["Socket authentication lookup failed"]]);
});

test("account deletion disconnects account sockets only after commit", async t => {
    const id = new Types.ObjectId();
    const calls = [];
    const session = {
        startTransaction() {},
        async commitTransaction() { calls.push("commit"); },
        async abortTransaction() { calls.push("abort"); },
        async endSession() { calls.push("end"); },
    };
    t.mock.method(mongoose, "startSession", async () => session);
    t.mock.method(User, "findById", () => ({ session: async () => ({ _id: id }) }));
    t.mock.method(ConversationMember, "find", () => ({ session: async () => [] }));
    t.mock.method(Message, "deleteMany", () => ({ session: async () => ({ deletedCount: 0 }) }));
    t.mock.method(User, "findByIdAndDelete", () => ({ session: async () => ({ _id: id }) }));
    const io = { in: room => ({
        disconnectSockets: close => calls.push(["disconnect", room, close]),
    }) };
    const onCommitted = () => disconnectAccountSockets(io, String(id));
    await deleteAccount(String(id), onCommitted);
    assert.deepEqual(calls, ["commit", "end", ["disconnect", `account:${id}`, true]]);

    calls.length = 0;
    session.commitTransaction = async () => { throw new Error("fixture commit failed"); };
    await assert.rejects(deleteAccount(String(id), onCommitted), /fixture commit failed/);
    assert.deepEqual(calls, ["abort", "end"]);
});

test("unexpected OAuth errors exclude sensitive driver details from logs and responses", async t => {
    t.mock.method(User.collection, "findOne", async () => { throw new Error(secret); });
    const recorded = t.mock.method(console, "error", () => {});
    const res = response();
    await oauthLogin({ body: oauthIdentity }, res);
    assert.equal(res.statusCode, 500);
    assert.equal(res.cookies.length, 0);
    assert.ok(!JSON.stringify(res.body).includes(secret));
    assert.deepEqual(recorded.mock.calls.map(call => call.arguments), [["OAuth exchange processing failed"]]);
});
