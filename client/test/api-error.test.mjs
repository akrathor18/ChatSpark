import { setupBrowser } from "./session-fixture.mjs";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AxiosError, AxiosHeaders, CanceledError } from "axios";
import ts from "typescript";

// Load the real TypeScript modules with the same root alias used by Next.js.
const sourceRoot = new URL("../", import.meta.url);
registerHooks({
    resolve(specifier, context, nextResolve) {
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

const { ApiError, getApiErrorMessage, isApiError, normalizeApiError } = await import("../api/api-error.ts");
const { default: api } = await import("../api/axios.ts");
const { useAuthStore } = await import("../store/useAuthStore.ts");
const { useUserStore } = await import("../store/useUserStore.ts");
const { useConversationStore } = await import("../features/chat/store/useConversationStore.ts");
const { useMessageStore } = await import("../features/chat/store/useMessageStore.ts");
const { useProfileStore } = await import("../features/profile/store/useProfileStore.ts");
const { sendMessage } = await import("../features/chat/services/message.service.ts");
const { createMessageSubmission } = await import("../features/chat/utils/messageSubmission.ts");
const { captureSession, sessionStore, terminateSession } =
    await import("../lib/session.ts");
const accountId = "123456789012345678901234";
const activateFixture = () => {
    sessionStore.setState(sessionStore.getInitialState(), true);
    sessionStore.setState({ status: "active", accountId, issuance: crypto.randomUUID(), verifiedTransition: crypto.randomUUID(),
        generation: 1, controller: new AbortController() });
};
beforeEach(() => { setupBrowser(); activateFixture(); });

const defaultAdapter = api.defaults.adapter;

afterEach(() => {
    terminateSession();
    api.defaults.adapter = defaultAdapter;
    delete globalThis.window;
    delete globalThis.document;
});

function httpFailure(status, data, headers = {}) {
    const config = { headers: new AxiosHeaders({ Authorization: "test fixture" }) };
    const response = { status, statusText: "", data, headers: new AxiosHeaders(headers), config };
    return new AxiosError("Axios failure", AxiosError.ERR_BAD_REQUEST, config, {}, response);
}

function respondWithFailure(status, data = {}) {
    api.defaults.adapter = async () => { throw httpFailure(status, data); };
}

test("keeps only selected failure metadata and preserves message precedence", () => {
    const error = normalizeApiError(httpFailure(422, {
        error: "First message", message: "Second message", code: "INVALID_INPUT", privateData: "fixture",
    }));
    assert.ok(isApiError(error));
    assert.equal(error.message, "First message");
    assert.equal(error.backendCode, "INVALID_INPUT");
    assert.equal(error.status, 422);
    assert.equal(error.kind, "validation");
    for (const key of ["config", "request", "response", "headers", "data", "cause"]) {
        assert.equal(key in error, false);
    }
    assert.equal(normalizeApiError(error), error);
    assert.equal(normalizeApiError(httpFailure(400, { error: {}, message: "Second" })).message, "Second");
    assert.equal(normalizeApiError(httpFailure(400, {})).message, "Axios failure");
    assert.equal(getApiErrorMessage("Display text"), "Display text");
    assert.equal(getApiErrorMessage(undefined, "Fallback"), "Fallback");
});

test("classifies HTTP errors separately from network and adapter failures", () => {
    for (const [status, kind, transient] of [
        [400, "validation", false], [422, "validation", false], [401, "authentication", false],
        [403, "forbidden", false], [404, "http", false], [408, "http", true],
        [429, "rate-limit", true], [500, "server", true], [501, "server", false], [503, "server", true],
    ]) {
        const error = normalizeApiError(httpFailure(status, {}));
        assert.deepEqual([error.status, error.kind, error.transient], [status, kind, transient]);
    }
    for (const [failure, kind, transient] of [
        [new AxiosError("Network Error", AxiosError.ERR_NETWORK), "network", true],
        [new AxiosError("Connection refused", "ECONNREFUSED"), "network", true],
        [new AxiosError("Request failed", undefined, undefined, {}), "network", true],
        [new AxiosError("timeout of 10000ms exceeded", AxiosError.ECONNABORTED), "timeout", true],
        [new AxiosError("timeout", AxiosError.ETIMEDOUT), "timeout", true],
        [new CanceledError("Cancelled by caller"), "cancelled", false],
        [new AxiosError("Request aborted", AxiosError.ECONNABORTED), "cancelled", false],
        [new AxiosError("Bad setup", AxiosError.ERR_BAD_OPTION), "unknown", false],
        [new Error("Unexpected"), "unknown", false],
        [null, "unknown", false],
    ]) {
        const error = normalizeApiError(failure);
        assert.deepEqual([error.kind, error.transient, error.status], [kind, transient, undefined]);
    }
});

test("handles retry seconds, HTTP dates, and bounded fallback metadata", t => {
    const now = Date.UTC(2026, 0, 1);
    t.mock.method(Date, "now", () => now);
    const delay = (header, retryAfter) => normalizeApiError(
        httpFailure(429, { retryAfter }, { "rEtRy-AfTeR": header }),
    ).retryAfterMs;
    assert.equal(delay("12", 20), 12_000);
    assert.equal(delay("0", 20), 0);
    assert.equal(delay(new Date(now + 10_000).toUTCString(), 20), 10_000);
    for (const header of [
        undefined, "invalid", "1.5", "-5", "999999999999999999",
        new Date(now - 1000).toUTCString(), new Date(now + 8 * 86400_000).toUTCString(),
    ]) {
        assert.equal(delay(header, 3), 3000);
    }
    for (const body of [null, undefined, "10", -1, Infinity, 999999999999]) {
        assert.equal(delay("invalid", body), undefined);
    }
});

test("unwraps successful responses and keeps the credential and timeout defaults", async () => {
    api.defaults.adapter = async config => {
        assert.equal(config.withCredentials, true);
        assert.equal(config.timeout, 10_000);
        return { data: { value: 42 }, status: 200, statusText: "OK", headers: {}, config };
    };
    assert.deepEqual(await api.get("/fixture"), { value: 42 });
});

test("only current coded auth failures end the session", async () => {
    api.defaults.adapter = async config => {
        const error = httpFailure(403, { message: "Forbidden" });
        error.config = config;
        throw error;
    };
    await assert.rejects(api.get("/users/profile"), { kind: "forbidden" });
    assert.equal(sessionStore.getState().status, "active");

    api.defaults.adapter = async config => {
        const error = httpFailure(403, { message: "Invalid token", code: "AUTH_INVALID" });
        error.config = config;
        throw error;
    };
    await assert.rejects(api.get("/users/profile"), { kind: "cancelled" });
    assert.equal(sessionStore.getState().status, "locked");
});

test("server-side 401 rejects without requiring a browser global", async () => {
    respondWithFailure(401);
    await assert.rejects(api.get("/fixture"), { kind: "authentication", status: 401 });
});

test("an aborted request is classified and a transient message write makes one attempt", async () => {
    let attempts = 0;
    api.defaults.adapter = async () => {
        attempts++;
        throw new AxiosError("Network Error", AxiosError.ERR_NETWORK);
    };
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(api.get("/fixture", { signal: controller.signal }), { kind: "cancelled" });
    assert.equal(attempts, 0);
    await assert.rejects(sendMessage("fixture", "hello"), { kind: "network", transient: true });
    assert.equal(attempts, 1);
});

test("stores retain display strings and reset loading while preserving structured failures", async t => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "log", () => {});
    respondWithFailure(422, { message: "Server feedback", code: "INVALID_INPUT" });

    assert.equal(await useAuthStore.getState().login("test@example.test", "fixture"), false);
    assert.equal(useAuthStore.getState().isLoading, false);
    assert.equal(useAuthStore.getState().error, "Server feedback");
    activateFixture();
    await useUserStore.getState().searchUsers("fixture");
    assert.equal(useUserStore.getState().isSearching, false);
    assert.equal(useUserStore.getState().error, "Server feedback");

    await assert.rejects(useConversationStore.getState().fetchConversations(), {
        kind: "validation", backendCode: "INVALID_INPUT",
    });
    assert.equal(useConversationStore.getState().isLoading, false);
    assert.equal(useConversationStore.getState().error, "Server feedback");
    useConversationStore.setState({ selectedConversationId: "fixture" });
    await useMessageStore.getState().fetchMessages("fixture");
    assert.equal(useMessageStore.getState().isLoading, false);
    assert.equal(useMessageStore.getState().error, "Server feedback");

    await useProfileStore.getState().getProfile();
    assert.equal(useProfileStore.getState().isLoading, false);
    assert.equal(useProfileStore.getState().error, "Server feedback");
    await useProfileStore.getState().checkUsername("fixture");
    assert.equal(useProfileStore.getState().isCheckingUsername, false);
    assert.equal(useProfileStore.getState().usernameMessage, "Error checking username");
    assert.equal(useProfileStore.getState().error, "Server feedback");
    assert.equal(await useProfileStore.getState().changePassword({}), false);
    assert.equal(useProfileStore.getState().isLoading, false);
    assert.equal(useProfileStore.getState().error, "Password update failed");
    await assert.rejects(useProfileStore.getState().updateUsername("fixture"), {
        name: ApiError.name, message: "Server feedback", status: 422, backendCode: "INVALID_INPUT",
    });
    assert.equal(useProfileStore.getState().isLoading, false);
    assert.equal(useProfileStore.getState().error, "Failed to update username");
    await assert.rejects(useProfileStore.getState().updateProfile({}), {
        name: ApiError.name, message: "Server feedback", status: 422, backendCode: "INVALID_INPUT",
    });
    assert.equal(useProfileStore.getState().isLoading, false);
    assert.equal(useProfileStore.getState().error, "Failed to update profile");
});

test("failed optimistic chat deletion reconciles the authorized conversation", async t => {
    t.mock.method(console, "error", () => {});
    const previous = { conversationId: "fixture" };
    useConversationStore.setState({ conversations: [previous] });
    let optimisticConversations;
    const refreshed = { ...previous, unreadCount: 4, lastMessage: "authorized replacement" };
    api.defaults.adapter = async config => {
        if (config.method === "get") return historyResponse({ data: [refreshed] }, config);
        optimisticConversations = useConversationStore.getState().conversations;
        throw httpFailure(403, { message: "Rejected" });
    };
    await useConversationStore.getState().deleteChatForUser("fixture");
    assert.deepEqual(optimisticConversations, []);
    assert.deepEqual(useConversationStore.getState().conversations, [refreshed]);
    assert.match(useConversationStore.getState().deleteIssues.fixture, /rejected/);
});

test("an aborted username check cannot overwrite a newer result", async () => {
    let completeOld;
    api.defaults.adapter = config => {
        const respond = available => ({ data: { available, message: "Fixture" }, status: 200, statusText: "OK", headers: {}, config });
        if (config.params.username === "older") {
            return new Promise(resolve => { completeOld = () => resolve(respond(false)); });
        }
        return Promise.resolve(respond(true));
    };
    const { checkUsername } = useProfileStore.getState();
    const controller = new AbortController();
    const old = checkUsername("older", controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof completeOld, "function");
    controller.abort();
    await checkUsername("newer");
    completeOld();
    await old;
    assert.equal(useProfileStore.getState().usernameAvailable, true);
    assert.equal(useProfileStore.getState().usernameCheckValue, "newer");
    assert.equal(useProfileStore.getState().isCheckingUsername, false);
});

test("termination locks synchronously, aborts work and fences stale server activation", () => {
    const scope = captureSession();
    useMessageStore.setState({ messages: { old: [{ id: "old" }] }, isLoading: true });
    let stateOnAbort;
    scope.signal.addEventListener("abort", () => { stateOnAbort = sessionStore.getState().status; });
    terminateSession();
    assert.equal(stateOnAbort, "locked");
    assert.deepEqual(useMessageStore.getState().messages, {});
    assert.equal(useMessageStore.getState().isLoading, false);
    assert.equal(captureSession(), null);
});

test("an old private request cannot apply its late 401 to a replacement generation", async () => {
    let rejectOld;
    api.defaults.adapter = config => new Promise((_, reject) => {
        assert.equal(config.headers.get("X-ChatSpark-Expected-Account"), accountId);
        rejectOld = () => {
            const error = httpFailure(401, { message: "Expired", code: "AUTH_EXPIRED" });
            error.config = config;
            reject(error);
        };
    });
    const old = api.get("/users/profile");
    const rejected = assert.rejects(old, { kind: "cancelled" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof rejectOld, "function");
    terminateSession();
    // Model a separately verified replacement while the old adapter completes.
    sessionStore.setState({
        status: "active", accountId: "123456789012345678901235",
        generation: sessionStore.getState().generation + 1, controller: new AbortController(),
    });
    rejectOld();
    await rejected;
    assert.equal(sessionStore.getState().status, "active");
});

test("old optimistic rollback and loading completion cannot repopulate cleared stores", async () => {
    const before = { conversationId: "old" };
    useConversationStore.setState({ conversations: [before] });
    let fail;
    api.defaults.adapter = config => new Promise((_, reject) => {
        fail = () => {
            const error = httpFailure(503, { message: "Fixture" });
            error.config = config;
            reject(error);
        };
    });
    const operation = useConversationStore.getState().deleteChatForUser("old");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof fail, "function");
    terminateSession();
    const replacement = { conversationId: "new" };
    useConversationStore.setState({ conversations: [replacement], isLoading: true });
    fail();
    await operation;
    assert.deepEqual(useConversationStore.getState().conversations, [replacement]);
    assert.equal(useConversationStore.getState().isLoading, true);
});

test("logout locks before I/O and a network failure leaves recovery explicit", async () => {
    useProfileStore.setState({ user: { _id: accountId } });
    setupBrowser(sessionStore.getState().verifiedTransition);
    let calls = 0;
    api.defaults.adapter = async config => {
        calls++;
        assert.equal(sessionStore.getState().status, "locked");
        assert.equal(useProfileStore.getState().user, null);
        assert.equal(config.headers.get("X-ChatSpark-Expected-Account"), accountId);
        throw new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
    };
    assert.equal(await useAuthStore.getState().logout(), false);
    assert.equal(calls, 1);
    assert.equal(sessionStore.getState().ambiguous, true);
    assert.match(sessionStore.getState().notice, /unconfirmed/);
    assert.equal(useAuthStore.getState().isLoading, false);
});

const { mountCoordination, credentialOperation, finishOAuth, reconcile } = await import("../lib/browser-session.ts");
const { eligible, publishDenial, writeRecord, readHead, namespace } = await import("../lib/transition-record.ts");

test("tab visibility and same-session verification preserve private state, but denial still fences it", async t => {
    const id = crypto.randomUUID();
    setupBrowser(id);
    sessionStore.setState(sessionStore.getInitialState(), true);
    const answer = { accountId, isOnboarded: true, issuance: crypto.randomUUID(), transitionId: id };
    const read = t.mock.method(globalThis, "fetch", async () => Response.json(answer));
    const stop = mountCoordination();
    try {
        await new Promise(resolve => setImmediate(resolve));
        const scope = captureSession();
        assert.ok(scope);
        useConversationStore.getState().setSelectedConversationId("A");
        document.visibilityState = "hidden";
        document.dispatchEvent(new Event("visibilitychange"));
        assert.equal(scope.signal.aborted, false);
        document.visibilityState = "visible";
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
        assert.equal(read.mock.callCount(), 1);
        await reconcile(true);
        assert.deepEqual(captureSession(), scope);
        assert.equal(useConversationStore.getState().selectedConversationId, "A");
        document.visibilityState = "hidden";
        publishDenial(crypto.randomUUID(), id);
        await reconcile();
        assert.equal(scope.signal.aborted, true);
        assert.equal(useConversationStore.getState().selectedConversationId, null);
    } finally { stop(); }
});

test("malformed notifications are ignored and stale or duplicate notifications read current eligibility", async t => {
    const id = crypto.randomUUID();
    setupBrowser(id);
    sessionStore.setState(sessionStore.getInitialState(), true);
    let channel;
    let closed = false;
    const original = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = class {
        constructor() {
            channel = {
                onmessage: null,
                close() { closed = true; },
                postMessage() { assert.fail("Receiving must never rebroadcast"); },
            };
            return channel;
        }
    };
    t.after(() => { globalThis.BroadcastChannel = original; });
    const read = t.mock.method(globalThis, "fetch", async () => Response.json({
        accountId, isOnboarded: true, issuance: crypto.randomUUID(), transitionId: id,
    }));
    const stop = mountCoordination();
    await new Promise(resolve => setImmediate(resolve));
    const scope = captureSession();
    assert.ok(scope);
    const old = { v: 1, kind: "changed", transitionId: crypto.randomUUID() };
    channel.onmessage({ data: JSON.stringify(old) });
    channel.onmessage({ data: JSON.stringify(old) });
    assert.equal(captureSession().signal, scope.signal);
    publishDenial(crypto.randomUUID(), id);
    for (const data of [null, { ...old, v: 2 }, { ...old, extra: true }, { ...old, transitionId: "x".repeat(1000) }]) {
        channel.onmessage({ data: JSON.stringify(data) });
        assert.equal(scope.signal.aborted, false);
    }
    channel.onmessage({ data: JSON.stringify(old) });
    assert.equal(scope.signal.aborted, true);
    assert.equal(read.mock.callCount(), 1);
    stop();
    assert.equal(closed, true);
});

test("a denial arriving during explicit verification survives the older completion", async t => {
    const values = setupBrowser();
    values.set("theme", "dark");
    let finish, attempt;
    t.mock.method(globalThis, "fetch", () => new Promise(resolve => { finish = resolve; }));
    const login = credentialOperation("login", async id => { attempt = id; return { user: { _id: accountId } }; });
    await new Promise(resolve => setImmediate(resolve));
    const newer = crypto.randomUUID();
    publishDenial(newer, attempt);
    finish(Response.json({ accountId, issuance: crypto.randomUUID(), transitionId: attempt, isOnboarded: true }));
    assert.equal(await login, false);
    assert.equal(eligible(), null);
    assert.equal(values.get(namespace + "deny." + newer), attempt);
    assert.equal(values.get("theme"), "dark");
});

test("a suspended document cannot submit stale deletion against a newer verified account", async () => {
    const newer = crypto.randomUUID();
    setupBrowser(newer);
    let calls = 0;
    assert.equal(await credentialOperation("delete", async () => { calls++; }), false);
    assert.equal(calls, 0);
    assert.equal(eligible().id, newer);
});

test("storage failures lock the document and prevent credential I/O", async t => {
    const id = sessionStore.getState().verifiedTransition;
    const values = setupBrowser(id);
    t.mock.method(localStorage, "setItem", () => { throw Error("quota"); });
    t.mock.method(localStorage, "removeItem", () => { throw Error("disabled"); });
    let calls = 0;
    assert.equal(await credentialOperation("logout", async () => { calls++; }), false);
    assert.equal(calls, 0);
    assert.equal(captureSession(), null);
    assert.match(sessionStore.getState().notice, /could not save/);
    assert.ok(values.get(namespace + "head"));
});

test("a busy credential lock publishes denial without queuing logout", async () => {
    setupBrowser(sessionStore.getState().verifiedTransition);
    navigator.locks.request = (name, options, fn) => {
        if (name.endsWith(".state")) return options({});
        assert.deepEqual(options, { ifAvailable: true });
        return fn(null);
    };
    assert.equal(await credentialOperation("logout", () => assert.fail("unexpected logout")), false);
    assert.equal(eligible(), null);
});

test("OAuth completion requires the pending provider attempt and matching verified credential", async t => {
    setupBrowser();
    const id = crypto.randomUUID();
    globalThis.sessionStorage = { getItem: () => id, removeItem() {} };
    t.after(() => { delete globalThis.sessionStorage; });
    const record = { v: 1, id, op: "github", phase: "pending" };
    writeRecord(record);
    publishDenial(id);
    let transitionId = crypto.randomUUID();
    const read = t.mock.method(globalThis, "fetch", async () => Response.json({
        accountId, issuance: crypto.randomUUID(), transitionId, isOnboarded: true,
    }));
    assert.equal(await finishOAuth(id), false);
    transitionId = id;
    assert.equal(await finishOAuth(crypto.randomUUID()), false);
    assert.equal(await finishOAuth(id), true);
    assert.equal(eligible().id, id);
    assert.equal(await finishOAuth(id), false);
    assert.equal(read.mock.callCount(), 2);
});

test("missing, corrupted, and unsupported durable eligibility never requests private identity", async t => {
    const values = setupBrowser();
    const read = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected verification"));
    const stop = mountCoordination();
    try {
        for (const raw of ["{", JSON.stringify({ v: 2 }), JSON.stringify({ v: 1, id: crypto.randomUUID(), op: "logout", phase: "eligible" })]) {
            values.set(namespace + "head", raw);
            assert.throws(readHead);
            await reconcile();
            assert.equal(captureSession(), null);
        }
        values.clear();
        await reconcile();
        assert.equal(read.mock.callCount(), 0);
    } finally { stop(); }
});

const cursorTime = "2026-12-14T09:15:30.123Z";
const historyId = n => n.toString(16).padStart(24, "0");
const historyRow = (n, extra = {}) => ({
    _id: historyId(n), createdAt: cursorTime, conversationId: "A", content: "fixture", status: "sent", ...extra,
});
const historyPage = (rows, hasMore = false) => ({
    messages: rows,
    hasMore,
    nextCursor: hasMore ? { id: rows[0]._id, createdAt: rows[0].createdAt } : null,
});
const historyRows = (start, end) => Array.from({ length: end - start + 1 }, (_, index) => historyRow(start + index));
const getHistory = () => useMessageStore.getState();

test("read receipt workload counts store updates and message traversals", () => {
    const idFor = n => n.toString(16).padStart(24, "0");
    const samples = 25;
    for (const size of [1, 10, 50, 100]) {
        const ids = Array.from({ length: size }, (_, i) => idFor(i + 1));
        const durations = [];
        let updates = 0;
        let traversals = 0;
        let conversationUpdates = 0;
        const stopMessages = useMessageStore.subscribe(() => updates++);
        const stopConversations = useConversationStore.subscribe(() => conversationUpdates++);
        try {
            for (let sample = 0; sample < samples; sample++) {
                const rows = Array.from({ length: 101 }, (_, i) => ({ _id: idFor(i + 1), status: "sent" }));
                // Count each full message-array map, including maps on replacement arrays.
                class MeasuredRows extends Array {
                    map(callback) { traversals++; return super.map(callback); }
                }
                const unrelated = [{ _id: idFor(102), status: "sent" }];
                useMessageStore.setState({ messages: { A: MeasuredRows.from(rows), B: unrelated } });
                updates--;
                const store = getHistory();
                const start = performance.now();
                store.markMessagesRead("A", ids);
                durations.push(performance.now() - start);
                assert.deepEqual(Array.from(getHistory().messages.A.slice(0, size), row => row.status), Array(size).fill("read"));
                assert.equal(getHistory().messages.A[100], rows[100]);
                assert.equal(getHistory().messages.B, unrelated);
            }
        } finally {
            stopMessages();
            stopConversations();
        }
        assert.equal(updates, samples);
        assert.equal(traversals, samples);
        assert.equal(conversationUpdates, 0);
        durations.sort((a, b) => a - b);
        console.log("RECEIPT CLIENT", JSON.stringify({ size, messageUpdates: updates / samples,
            messageTraversals: traversals / samples, conversationUpdates, conversationTraversals: 0,
            medianMs: durations[Math.floor(samples / 2)] }));
    }
});

test("read receipt batches preserve monotonic status and do not restore hidden or retired rows", () => {
    selectHistory("A");
    const rows = historyRows(1, 4).map(row => ({ ...row, status: "sent" }));
    const other = historyRow(5, { conversationId: "B", status: "sent" });
    useMessageStore.setState({ messages: { A: rows, B: [other] } });
    getHistory().markAsUnsent("A", historyId(2));
    getHistory().confirmRemoval("A", historyId(3));
    selectHistory("B");
    const before = getHistory().messages;
    getHistory().markMessagesRead("A", [historyId(1), historyId(2), historyId(3), historyId(1)]);
    const after = getHistory().messages;
    assert.equal(after.A[0].status, "read");
    assert.equal(after.A[1].content, "");
    assert.equal(after.A[1].isUnsent, true);
    assert.equal(after.A.some(row => row._id === historyId(3)), false);
    assert.equal(after.A[2], before.A[2]);
    assert.equal(after.B, before.B);
    getHistory().markMessagesRead("A", [historyId(2), historyId(1), historyId(3)]);
    assert.equal(getHistory().messages, after);
    getHistory().updateMessage("A", historyId(1), { status: "sent" });
    assert.equal(getHistory().messages.A[0].status, "read");
    terminateSession();
    getHistory().markMessagesRead("A", [historyId(1)]);
    assert.deepEqual(getHistory().messages, {});
});
const selectHistory = id => useConversationStore.setState({ selectedConversationId: id });
const historyResponse = (data, config) => ({ data, config, status: 200, headers: new AxiosHeaders() });
const mockHistoryAdapter = (t, impl) => (api.defaults.adapter = t.mock.fn(impl));

test("authoritative participant omission clears selected and cached last-seen timestamps", async t => {
    const chat = useConversationStore.getState;
    const timestamp = "2026-12-01T12:00:00.000Z";
    const participant = { _id: accountId, name: "Peer", lastSeen: timestamp };
    useConversationStore.setState({ conversations: [{ conversationId: "A", user: participant }],
        selectedConversationId: "A", selectedConversationUser: { user: { id: accountId, lastSeen: timestamp } } });
    chat().setUserOnline(accountId, false, timestamp);
    const { lastSeen, ...hidden } = participant;
    mockHistoryAdapter(t, async config => historyResponse({ data: [{ conversationId: "A", user: hidden }] }, config));
    await chat().fetchConversations();
    assert.equal(chat().selectedConversationUser.user.lastSeen, undefined);
    assert.equal(chat().userStatus[accountId].lastSeen, undefined);
    assert.equal(chat().conversations[0].user.lastSeen, undefined);
    mockHistoryAdapter(t, async config => historyResponse({ data: [{ conversationId: "A", user: { ...hidden, lastSeen } }] }, config));
    await chat().fetchConversations();
    assert.equal(chat().selectedConversationUser.user.lastSeen, timestamp);
    // Existing-conversation lookup must also clear previously retained participant copies.
    useConversationStore.setState({ conversations: [...chat().conversations, { conversationId: "B", user: participant }] });
    mockHistoryAdapter(t, async config => historyResponse({ data: { conversationId: "A", user: hidden } }, config));
    await chat().createConversation(accountId);
    assert.ok(chat().conversations.every(row => row.user.lastSeen === undefined));
    assert.equal(chat().selectedConversationUser.user.lastSeen, undefined);
});

const { loadMessageInfo } = await import("../features/chat/services/messageInfoRequest.ts");

test("late withdrawn info A and stale errors cannot affect B or a reopened A", async () => {
    const a = { conversationId: "A", messageId: historyId(1) };
    const b = { conversationId: "A", messageId: historyId(2) };
    const reopened = { ...a };
    let owner = a;
    const results = [];
    const pending = [];
    const start = target => loadMessageInfo(target, captureSession(), new AbortController().signal,
        () => owner === target, result => results.push(result), () => new Promise((resolve, reject) => pending.push({ resolve, reject })));
    const dto = target => ({ _id: target.messageId, conversationId: target.conversationId, content: "fixture" });
    const first = start(a);
    owner = null; // confirmed unsend or private deletion closes A
    owner = b;
    const second = start(b);
    pending[0].resolve(dto(a));
    await first;
    assert.deepEqual(results, []); // B remains loading
    owner = reopened;
    const third = start(reopened);
    pending[1].reject(new Error("obsolete failure"));
    await second;
    assert.deepEqual(results, []);
    pending[2].resolve(dto(reopened));
    await third;
    assert.deepEqual(results, [{ status: "success", info: dto(reopened) }]);
});

test("message info ignores closure, aborted Strict Mode attempts and session replacement; rejects mismatches", async () => {
    const target = { conversationId: "A", messageId: historyId(5) };
    const dto = { _id: target.messageId, conversationId: target.conversationId, content: "fixture" };
    for (const reason of ["close", "abort", "session", "wrong message", "wrong conversation", "withdrawn"]) {
        const results = [];
        const controller = new AbortController();
        let owned = true;
        let release;
        const task = loadMessageInfo(target, captureSession(), controller.signal, () => owned,
            result => results.push(result), () => new Promise(resolve => { release = resolve; }));
        if (reason === "close") owned = false;
        if (reason === "abort") controller.abort();
        if (reason === "session") { terminateSession(); activateFixture(); }
        release({ ...dto, ...(reason === "wrong message" && { _id: historyId(6) }),
            ...(reason === "wrong conversation" && { conversationId: "B" }), ...(reason === "withdrawn" && { isUnsent: true }) });
        await task;
        assert.deepEqual(results, ["close", "abort", "session"].includes(reason) ? [] : [{ status: "error" }]);
    }
});

test("message info completion is rejected when its canonical row is withdrawn or privately removed", async () => {
    selectHistory("A");
    for (const [index, remove] of [false, true].entries()) {
        const row = historyRow(index + 20);
        getHistory().addMessage(row);
        const target = { conversationId: "A", messageId: row._id };
        let finish;
        const results = [];
        const ownsVisibleRow = () => useConversationStore.getState().selectedConversationId === target.conversationId &&
            getHistory().messages.A.some(message => message._id === target.messageId && !message.isUnsent);
        const task = loadMessageInfo(target, captureSession(), new AbortController().signal, ownsVisibleRow,
            result => results.push(result), () => new Promise(resolve => { finish = resolve; }));
        if (remove) getHistory().removeMessage("A", row._id);
        else getHistory().markAsUnsent("A", row._id);
        finish(row);
        await task;
        assert.deepEqual(results, []);
    }
});

test("cursor pagination merges current live state, observations and optimistic confirmations", async t => {
    selectHistory("A");
    const initial = historyRows(101, 150);
    let release;
    const http = mockHistoryAdapter(t, async config => {
        assert.equal(config.params.pagination, "cursor");
        if (!config.params.beforeId) return historyResponse(historyPage(initial, true), config);
        assert.equal(config.params.beforeId, historyId(101));
        assert.equal(config.params.beforeCreatedAt, cursorTime);
        return new Promise(resolve => { release = page => resolve(historyResponse(page, config)); });
    });
    await getHistory().fetchMessages("A");
    assert.equal(getHistory().history.A.nextCursor.id, historyId(101));
    getHistory().addMessage({ conversationId: "A", tempId: "pending", status: "unknown" });
    getHistory().addMessage({ conversationId: "A", tempId: "confirmed", status: "sending" });
    const older = getHistory().fetchOlderMessages("A");
    await new Promise(resolve => setImmediate(resolve));
    await getHistory().fetchOlderMessages("A");
    assert.equal(http.mock.callCount(), 2);
    getHistory().addMessage(historyRow(164));
    getHistory().addMessage(historyRow(165, { tempId: "confirmed" }));
    getHistory().addMessage(historyRow(65, { content: "known live revision" }));
    getHistory().updateMessage("A", historyId(52), { content: "edited", isEdited: true });
    getHistory().markMessagesRead("A", [historyId(53), historyId(54), historyId(55)]);
    getHistory().markAsUnsent("A", historyId(54));
    getHistory().removeMessage("A", historyId(55));
    const start = getHistory().history.A.firstItemIndex;
    const olderRows = historyRows(51, 100);
    olderRows[5].replyTo = { _id: historyId(54), content: "stale quotation" };
    release(historyPage(olderRows, true));
    await older;
    const rows = getHistory().messages.A;
    const byId = n => rows.find(row => row._id === historyId(n));
    assert.equal(rows.filter(row => row._id === historyId(65)).length, 1);
    assert.equal(byId(65).content, "known live revision");
    assert.equal(byId(52).content, "edited");
    assert.equal(byId(53).status, "read");
    assert.equal(byId(54).isUnsent, true);
    assert.equal(byId(56).replyTo.isUnsent, true);
    assert.equal(byId(56).replyTo.content, "");
    assert.equal(byId(55), undefined);
    assert.ok(byId(164));
    assert.equal(byId(165).tempId, "confirmed");
    assert.equal(rows.find(row => row.tempId === "pending").status, "unknown");
    assert.equal(getHistory().history.A.nextCursor.id, historyId(51));
    assert.equal(getHistory().history.A.firstItemIndex, start - 48);
    getHistory().addMessage(historyRow(166));
    assert.equal(getHistory().history.A.firstItemIndex, start - 48);
    http.mock.mockImplementation(async config => {
        assert.equal(config.params.beforeId, historyId(51));
        return historyResponse(historyPage([]), config);
    });
    await getHistory().fetchOlderMessages("A");
    assert.equal(getHistory().history.A.nextCursor, null);
    assert.equal(getHistory().history.A.hasMore, false);
});

test("REST send accepts the same submission ID across explicit retries", async () => {
    const requests = [];
    api.defaults.adapter = async config => {
        requests.push(JSON.parse(config.data));
        return { data: {}, status: 200, statusText: "", headers: {}, config };
    };
    const first = createMessageSubmission("A", "message", historyId(50));
    await sendMessage(first.conversationId, first.content, first);
    await sendMessage(first.conversationId, first.content, first);
    await sendMessage("A", "message");
    assert.match(first.clientMessageId, /^[a-f0-9-]{14}4[a-f0-9-]{21}$/);
    assert.deepEqual(requests.slice(0, 2), [first, first]);
    assert.notEqual(requests[2].clientMessageId, first.clientMessageId);
});

test("private duplicate confirmations reconcile a pending row while preserving newer canonical state", () => {
    const key = crypto.randomUUID();
    const pending = { conversationId: "A", senderId: accountId, clientMessageId: key, tempId: "stable-render-key",
        status: "unknown", content: "original" };
    const canonical = historyRow(31, { senderId: accountId, clientMessageId: key, content: "original", status: "sent" });
    assert.equal(getHistory().addMessage(canonical, true), false);
    getHistory().addMessage(pending);
    assert.equal(getHistory().addMessage({ ...canonical, senderId: "peer" }, true), false);
    getHistory().addMessage({ ...canonical, clientMessageId: undefined, content: "edited", status: "read" });
    assert.equal(getHistory().addMessage(canonical, true), true);
    assert.equal(getHistory().addMessage(canonical, true), false);
    assert.deepEqual(getHistory().messages.A, [{ ...canonical,
        content: "edited", status: "read", tempId: pending.tempId }]);
    getHistory().markAsUnsent("A", canonical._id);
    assert.equal(getHistory().addMessage(canonical, true), false);
    assert.equal(getHistory().messages.A[0].content, "");
});

test("history recovers a dispatched send by its client message ID without replay", async t => {
    selectHistory("A");
    const key = crypto.randomUUID();
    const row = historyRow(31, { senderId: accountId, clientMessageId: key, content: "canonical", status: "sent" });
    const http = mockHistoryAdapter(t, async config => historyResponse(historyPage([row]), config));
    getHistory().addMessage({ conversationId: "A", senderId: accountId, clientMessageId: key,
        tempId: "retained-key", status: "unknown", content: "uncertain" });
    await getHistory().fetchMessages("A");
    assert.deepEqual(getHistory().messages.A, [{ ...row, tempId: "retained-key" }]);
    assert.equal(http.mock.callCount(), 1);
    assert.equal(http.mock.calls[0].arguments[0].method, "get");
});

test("confirmation-only history reconciles a canonical send without replacing loaded rows or marking unmatched sends sent", async t => {
    selectHistory("A");
    const key = crypto.randomUUID();
    const pending = { conversationId: "A", senderId: accountId, clientMessageId: key, tempId: "optimistic", status: "unknown" };
    const unmatched = { ...pending, clientMessageId: crypto.randomUUID(), tempId: "unmatched" };
    const existing = historyRows(1, 50);
    const canonical = historyRow(51, { senderId: accountId, clientMessageId: key, status: "sent" });
    const http = mockHistoryAdapter(t, async config => historyResponse(historyPage(existing, true), config));
    await getHistory().fetchMessages("A");
    const pagination = getHistory().history.A;
    getHistory().addMessage(pending);
    getHistory().addMessage(unmatched);
    http.mock.mockImplementation(async config => historyResponse(historyPage([canonical, historyRow(52)]), config));
    await getHistory().reconcilePending("A");
    assert.deepEqual(getHistory().messages.A, [...existing, { ...canonical, tempId: pending.tempId }, unmatched]);
    assert.strictEqual(getHistory().history.A, pagination);
    assert.equal(http.mock.calls[1].arguments[0].method, "get");
});

test("older-page errors retry the same cursor and definitive access errors clear only its history", async t => {
    selectHistory("A");
    const http = mockHistoryAdapter(t, async config =>
        historyResponse(historyPage(historyRows(101, 150), true), config));
    await getHistory().fetchMessages("A");
    const cursor = getHistory().history.A.nextCursor;
    http.mock.mockImplementation(async () => { throw httpFailure(503, { message: "Unavailable" }); });
    await getHistory().fetchOlderMessages("A");
    assert.deepEqual(getHistory().history.A.nextCursor, cursor);
    assert.equal(getHistory().history.A.olderError, "Unavailable");
    http.mock.mockImplementation(async config => {
        assert.equal(config.params.beforeId, cursor.id);
        return historyResponse([], config);
    });
    await getHistory().fetchOlderMessages("A");
    assert.match(getHistory().history.A.olderError, /invalid message history/);
    assert.deepEqual(getHistory().history.A.nextCursor, cursor);
    http.mock.mockImplementation(async () => { throw httpFailure(404, { message: "Conversation not found" }); });
    await getHistory().fetchOlderMessages("A");
    assert.equal(getHistory().history.A, undefined);
    assert.equal(getHistory().messages.A, undefined);
    assert.equal(sessionStore.getState().status, "active");
});

test("A to B to A and account replacement abort stale reads without clearing newer loading state", async t => {
    const pending = [];
    mockHistoryAdapter(t, config => new Promise(resolve => pending.push({ config, resolve })));
    const flush = () => new Promise(resolve => setImmediate(resolve));
    selectHistory("A");
    const first = getHistory().fetchMessages("A");
    await flush();
    selectHistory("B");
    selectHistory("A");
    const replacement = getHistory().fetchMessages("A");
    await flush();
    assert.equal(pending[0].config.signal.aborted, true);
    pending[0].resolve(historyResponse(historyPage([historyRow(1)]), pending[0].config));
    await first;
    assert.equal(getHistory().history.A.loading, "initial");
    assert.equal(getHistory().error, null);
    terminateSession();
    activateFixture();
    sessionStore.setState({ accountId: "abcdefabcdefabcdefabcdef" });
    selectHistory("A");
    const newAccount = getHistory().fetchMessages("A");
    await flush();
    assert.equal(pending[1].config.signal.aborted, true);
    pending[1].resolve(historyResponse(historyPage([historyRow(2)]), pending[1].config));
    await replacement;
    assert.equal(getHistory().history.A.loading, "initial");
    pending[2].resolve(historyResponse(historyPage([historyRow(3)]), pending[2].config));
    await newAccount;
    assert.deepEqual(getHistory().messages.A.map(row => row._id), [historyId(3)]);
    assert.equal(getHistory().history.A.loading, null);
    assert.equal(getHistory().error, null);
});
test("private deletion removes local reply previews and suppresses stale previews from in-flight history", async t => {
    selectHistory("A");
    const target = historyRow(100);
    const reply = { _id: target._id, content: "private fixture" };
    let release;
    mockHistoryAdapter(t, async config => config.params.beforeId
        ? new Promise(resolve => { release = page => resolve(historyResponse(page, config)); })
        : historyResponse(historyPage([target, historyRow(101, { replyTo: reply }), ...historyRows(102, 149)], true), config));
    await getHistory().fetchMessages("A");
    const older = getHistory().fetchOlderMessages("A");
    await new Promise(resolve => setImmediate(resolve));
    getHistory().removeMessage("A", target._id);
    release(historyPage([historyRow(50, { replyTo: reply })]));
    await older;
    assert.deepEqual(getHistory().messages.A.filter(row => row.replyTo === null).map(row => [row._id, row.replyTo]),
        [[historyId(50), null], [historyId(101), null]]);
});

test("confirmed withdrawal is terminal for loaded replies, composer and late confirmations", () => {
    selectHistory("A");
    const original = historyRow(10);
    const reply = { _id: original._id, content: original.content };
    for (const n of [11, 12]) getHistory().addMessage(historyRow(n, { replyTo: reply }));
    getHistory().addMessage(historyRow(13, { replyTo: { ...reply, _id: historyId(99) } }));
    useConversationStore.setState({ conversations: [{ conversationId: "A", lastMessageId: original._id, lastMessage: original.content }] });
    const target = { conversationId: "A", messageId: original._id };
    useConversationStore.getState().setReplyingTo(target);
    useConversationStore.getState().setEditingMessage(target);
    for (let i = 0; i < 2; i++) getHistory().markAsUnsent("A", original._id);
    getHistory().addMessage({ conversationId: "A", tempId: "pending", status: "sending" });
    getHistory().addMessage({ ...original, tempId: "pending" });
    getHistory().updateMessage("A", original._id, { content: "late edit" });
    const rows = getHistory().messages.A;
    assert.equal(rows.find(row => row._id === original._id).content, "");
    assert.ok(rows.slice(0, 2).every(row => row.replyTo.isUnsent && row.replyTo.content === ""));
    assert.equal(rows[2].replyTo.content, original.content);
    assert.equal(useConversationStore.getState().conversations[0].lastMessage, null);
    assert.equal(useConversationStore.getState().replyingTo, null);
    assert.equal(useConversationStore.getState().editingMessage, null);
});

test("composer selections clear on conversation transitions and cannot cross conversations", () => {
    const chat = useConversationStore.getState;
    const target = { conversationId: "A", messageId: historyId(10) };
    chat().setSelectedConversationId("A");
    getHistory().addMessage(historyRow(10));
    chat().setReplyingTo(target);
    chat().setEditingMessage(target);
    chat().setSelectedConversationId("A");
    assert.equal(chat().replyingTo, target);
    assert.equal(chat().editingMessage, target);
    chat().setSelectedConversationId("B");
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
    chat().setReplyingTo(target);
    chat().setEditingMessage(target);
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
    getHistory().markAsUnsent("A", target.messageId);
    chat().setSelectedConversationId("A");
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
    assert.equal(getHistory().messages.A[0].content, "");
    const other = { conversationId: "A", messageId: historyId(11) };
    chat().setReplyingTo(other);
    chat().setEditingMessage(other);
    chat().setSelectedConversationId(null);
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
});

test("withdrawal invalidates retained composer references independently of selection", () => {
    const chat = useConversationStore.getState;
    const target = { conversationId: "A", messageId: historyId(10) };
    const unrelated = { conversationId: "B", messageId: historyId(11) };
    getHistory().addMessage(historyRow(10));
    // Model a retained reference from an obsolete selection, independently of transition cleanup.
    useConversationStore.setState({ selectedConversationId: "B", replyingTo: target, editingMessage: target });
    getHistory().markAsUnsent("B", target.messageId);
    assert.equal(chat().replyingTo, target);
    assert.equal(chat().editingMessage, target);
    getHistory().markAsUnsent("A", target.messageId);
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
    chat().setReplyingTo(unrelated);
    chat().setEditingMessage(unrelated);
    getHistory().markAsUnsent("A", target.messageId);
    assert.equal(chat().replyingTo, unrelated);
    assert.equal(chat().editingMessage, unrelated);
});

test("obsolete session withdrawals cannot mutate replacement composer or message rows", () => {
    const chat = useConversationStore.getState;
    const target = { conversationId: "A", messageId: historyId(10) };
    chat().setSelectedConversationId("A");
    chat().setReplyingTo(target);
    chat().setEditingMessage(target);
    const previous = captureSession();
    terminateSession();
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
    activateFixture();
    chat().setSelectedConversationId("A");
    chat().setReplyingTo(target);
    chat().setEditingMessage(target);
    getHistory().addMessage(historyRow(10));
    getHistory().markAsUnsent("A", target.messageId, previous);
    chat().invalidateComposer("A", target.messageId, previous);
    assert.equal(chat().replyingTo, target);
    assert.equal(chat().editingMessage, target);
    assert.equal(getHistory().messages.A[0].content, "fixture");
});

test("confirmed private deletion clears only the viewer's affected composer", () => {
    const chat = useConversationStore.getState;
    const target = { conversationId: "A", messageId: historyId(10) };
    selectHistory("A");
    getHistory().addMessage(historyRow(10));
    getHistory().addMessage(historyRow(11, { replyTo: { _id: target.messageId, content: "fixture" } }));
    getHistory().addMessage(historyRow(12, { conversationId: "B" }));
    chat().setReplyingTo(target);
    chat().setEditingMessage(target);
    getHistory().removeMessage("A", target.messageId);
    chat().invalidatePreview("A", target.messageId);
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
    assert.equal(getHistory().messages.A[0].replyTo, null);
    assert.equal(getHistory().messages.B[0].content, "fixture");
});

test("authoritative history clears composer targets that are hidden or withdrawn", async t => {
    const chat = useConversationStore.getState;
    selectHistory("A");
    const target = { conversationId: "A", messageId: historyId(10) };
    getHistory().addMessage(historyRow(10));
    chat().setReplyingTo(target);
    chat().setEditingMessage(target);
    let complete;
    mockHistoryAdapter(t, config => new Promise(resolve => { complete = rows => resolve(historyResponse(historyPage(rows), config)); }));
    const request = getHistory().fetchMessages("A");
    await new Promise(resolve => setImmediate(resolve));
    complete([historyRow(10, { content: "", isUnsent: true }), historyRow(11)]);
    await request;
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
    const second = { conversationId: "A", messageId: historyId(11) };
    chat().setReplyingTo(second);
    chat().setEditingMessage(second);
    const hidden = getHistory().fetchMessages("A");
    await new Promise(resolve => setImmediate(resolve));
    complete([historyRow(12)]);
    await hidden;
    assert.equal(chat().replyingTo, null);
    assert.equal(chat().editingMessage, null);
});

test("initial history cannot restore a withdrawn message or quoted plaintext", async t => {
    selectHistory("A");
    let finish;
    mockHistoryAdapter(t, async config => new Promise(resolve => { finish = rows => resolve(historyResponse(historyPage(rows), config)); }));
    const loading = getHistory().fetchMessages("A");
    await new Promise(resolve => setImmediate(resolve));
    getHistory().markAsUnsent("A", historyId(10));
    finish([historyRow(10), historyRow(11, { replyTo: { _id: historyId(10), content: "old" } })]);
    await loading;
    assert.equal(getHistory().messages.A[0].content, "");
    assert.equal(getHistory().messages.A[1].replyTo.content, "");
    assert.equal(getHistory().history.A.hasMore, false);
});
test("uncertain previews refresh once and older conversation responses cannot restore withdrawn text", async t => {
    const store = () => useConversationStore.getState();
    const existing = { conversationId: "A", lastMessage: "withdrawn", unreadCount: 4 };
    const other = { conversationId: "B", lastMessage: "retained", unreadCount: 2 };
    useConversationStore.setState({ conversations: [existing, other], selectedConversationId: "B" });
    const replies = [];
    mockHistoryAdapter(t, async config => new Promise(resolve => {
        replies.push(rows => resolve(historyResponse({ data: rows }, config)));
    }));
    const stale = store().fetchConversations();
    await new Promise(resolve => setImmediate(resolve));
    store().invalidatePreview("A", historyId(15));
    store().invalidatePreview("A", historyId(15));
    assert.equal(store().conversations[0].lastMessage, null);
    assert.equal(store().conversations[1], other);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies.length, 2);
    replies[0]([existing, other]);
    await stale;
    assert.equal(store().conversations[0].lastMessage, null);
    replies[1]([{ ...existing, lastMessage: "authorized replacement" }, other]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(store().conversations[0].lastMessage, "authorized replacement");
    assert.equal(store().selectedConversationId, "B");
});
test("background preview verification changes only the requested summary", async t => {
    const viewer = useConversationStore.getState;
    const one = { conversationId: "A", lastMessage: "withdrawn", unreadCount: 5 };
    const two = { conversationId: "B", lastMessage: "keep", unreadCount: 1 };
    useConversationStore.setState({ conversations: [one, two] });
    let respond;
    mockHistoryAdapter(t, async config => new Promise(resolve => {
        respond = () => resolve(historyResponse({ data: [{ ...two, lastMessage: "old" },
            { ...one, unreadCount: 0, lastMessage: "current" }] }, config));
    }));
    viewer().invalidatePreview("A", historyId(1));
    await new Promise(resolve => setImmediate(resolve));
    selectHistory("B");
    respond();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(viewer().conversations, [{ ...one, lastMessage: "current" }, two]);
    assert.equal(viewer().selectedConversationId, "B");
});

test("failed Delete Chat cannot restore a sidebar preview after confirmed withdrawal", async () => {
    const conversationId = "123456789012345678901236";
    const messageId = historyId(10);
    const chat = useConversationStore.getState;
    useConversationStore.setState({ conversations: [{ conversationId, lastMessageId: messageId, lastMessage: "withdrawn fixture text" }] });
    let failDelete;
    api.defaults.adapter = config => config.method === "get"
        ? Promise.resolve(historyResponse({ data: [{ conversationId, lastMessageId: messageId, lastMessage: null }] }, config))
        : new Promise((_, reject) => {
            failDelete = () => {
                const error = httpFailure(503, { message: "Fixture" });
                error.config = config;
                reject(error);
            };
        });
    const deleting = chat().deleteChatForUser(conversationId);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof failDelete, "function");
    assert.equal(chat().conversations.length, 0);
    getHistory().markAsUnsent(conversationId, messageId);
    failDelete();
    await deleting;
    assert.notEqual(chat().conversations.find(row => row.conversationId === conversationId)?.lastMessage, "withdrawn fixture text");
});

function controlledConversationRequests(t) {
    const requests = [];
    mockHistoryAdapter(t, config => new Promise((resolve, reject) => {
        requests.push({ method: config.method, url: config.url,
            respond: data => resolve(historyResponse(data, config)),
            fail: (status = 503) => {
                const error = httpFailure(status, { message: "Fixture" });
                error.config = config;
                reject(error);
            },
            disconnect: () => reject(new AxiosError("Network Error", AxiosError.ERR_NETWORK, config)),
        });
    }));
    return requests;
}
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

const { createChatRecovery } = await import("../features/chat/services/chatRecovery.ts");
const { connectivityStore, socketDeliveryReady } = await import("../lib/connectivity.ts");
const recoveryA = "123456789012345678901236", recoveryB = "123456789012345678901237";
const recoveryPeer = { _id: "123456789012345678901238", name: "Peer" };
const recoveryRow = id => ({ conversationId: id, user: recoveryPeer, canSend: true, lastMessage: null, unreadCount: 0 });
function recoveryResponses(config) {
    if (config.url === "/conversations/") return { data: [recoveryRow(recoveryB)] }; // A is outside the first page
    if (config.url.startsWith("/conversations/")) return { data: recoveryRow(config.url.split("/").at(-1)) };
    if (config.url === "/users/profile") return { _id: accountId, name: "Viewer" };
    if (config.url === "/users/blocked") return [];
    if (config.url.startsWith("/messages/")) {
        const conversationId = config.url.split("/").at(-1);
        return historyPage([historyRow(10, { conversationId })]);
    }
    throw Error(`Unexpected recovery request ${config.url}`);
}
async function untilRecovery(condition) {
    for (let n = 0; n < 100; n++) { if (condition()) return; await nextTurn(); }
    assert.fail("Recovery condition did not complete");
}

test("recovery deadline releases a stalled read and fences its late denial", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    t.mock.method(Math, "random", () => 0.5);
    useConversationStore.getState().setSelectedConversationId(recoveryA);
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    let rejectDescriptor;
    mockHistoryAdapter(t, async config => {
        if (config.url === `/conversations/${recoveryA}` && !rejectDescriptor) {
            return new Promise((_, reject) => { rejectDescriptor = reject; });
        }
        return historyResponse(recoveryResponses(config), config);
    });
    const owner = createChatRecovery({ scope: captureSession(), connected: () => true, eligible: () => true,
        register: async () => {}, select: async id => ({ ok: true, conversationId: id, canSend: true }) });
    t.after(() => owner.dispose());
    owner.transportChanged();
    await untilRecovery(() => rejectDescriptor);
    t.mock.timers.tick(30_000);
    assert.equal(connectivityStore.getState().recoveryAttempts, 1);
    assert.equal(socketDeliveryReady(captureSession(), recoveryA), false);
    t.mock.timers.tick(1000);
    await untilRecovery(() => socketDeliveryReady(captureSession(), recoveryA));
    rejectDescriptor(new ApiError({ kind: "not-found", status: 404, message: "Old denial", transient: false }));
    await nextTurn();
    assert.equal(useConversationStore.getState().selectedConversationId, recoveryA);
    assert.equal(socketDeliveryReady(captureSession(), recoveryA), true);
});

test("logout during recovery cancels retry and fences a late room acknowledgement", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    useConversationStore.getState().setSelectedConversationId(recoveryA);
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    let reply;
    const requests = mockHistoryAdapter(t, async config => historyResponse(recoveryResponses(config), config));
    const scope = captureSession();
    const owner = createChatRecovery({ scope, connected: () => true, eligible: () => true,
        register: async () => {}, select: () => new Promise(resolve => { reply = resolve; }) });
    t.after(() => owner.dispose());
    owner.transportChanged();
    await untilRecovery(() => reply);
    const count = requests.mock.callCount();
    terminateSession();
    reply({ ok: true, conversationId: recoveryA, canSend: true });
    t.mock.timers.tick(120_000);
    await nextTurn();
    assert.equal(requests.mock.callCount(), count);
    assert.equal(socketDeliveryReady(scope, recoveryA), false);
});

test("recovery independently authorizes selected chat and allows delivery while the profile refresh is pending", async t => {
    useConversationStore.setState({ selectedConversationId: recoveryA });
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    const calls = [];
    let resolveProfile;
    const pendingProfile = new Promise(resolve => { resolveProfile = resolve; });
    mockHistoryAdapter(t, async config => {
        calls.push(config.url);
        if (config.url === "/users/profile") await pendingProfile;
        return historyResponse(recoveryResponses(config), config);
    });
    const owner = createChatRecovery({ scope: captureSession(), connected: () => true, eligible: () => true,
        register: async () => { calls.push("register"); }, select: async id => { calls.push("room"); return { ok: true, conversationId: id, canSend: Boolean(id) }; } });
    t.after(() => { owner.dispose(); resolveProfile(); });
    owner.transportChanged();
    assert.equal(socketDeliveryReady(captureSession(), recoveryA), false);
    await untilRecovery(() => socketDeliveryReady(captureSession(), recoveryA));
    assert.ok(calls.includes("/users/profile"));
    assert.ok(calls.indexOf("register") < calls.indexOf("room"));
    resolveProfile();
    assert.equal(calls.filter(path => path === "/conversations/").length, 1);
    assert.ok(calls.includes(`/conversations/${recoveryA}`));
    assert.equal(useConversationStore.getState().selectedConversationUser.user.id, recoveryPeer._id);
    assert.equal(useMessageStore.getState().messages[recoveryA].length, 1);
    assert.ok(!calls.some(path => path.endsWith("/read")));
    owner.wake(); await nextTurn();
    assert.equal(calls.filter(path => path === "/conversations/").length, 1);
});

test("recovery observes descriptor denial after an earlier authorized history read", async t => {
    const chat = useConversationStore.getState;
    chat().setSelectedConversationId(recoveryA);
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    let releaseList, revoked = false, historyAnswered = false, descriptorReads = 0;
    const listGate = new Promise(resolve => { releaseList = resolve; });
    mockHistoryAdapter(t, async config => {
        if (config.url === "/conversations/") await listGate;
        if (config.url === `/messages/${recoveryA}`) historyAnswered = true;
        if (config.url === `/conversations/${recoveryA}`) {
            descriptorReads++;
            if (revoked) throw httpFailure(404, {});
        }
        return historyResponse(recoveryResponses(config), config);
    });
    const owner = createChatRecovery({ scope: captureSession(), connected: () => true, eligible: () => true,
        register: async () => {}, select: async id => ({ ok: true, conversationId: id, canSend: Boolean(id) }) });
    t.after(() => { owner.dispose(); releaseList(); });
    owner.transportChanged();
    await untilRecovery(() => historyAnswered && useMessageStore.getState().messages[recoveryA]?.length === 1);
    assert.equal(socketDeliveryReady(captureSession(), recoveryA), false);
    revoked = true;
    releaseList();
    await untilRecovery(() => chat().selectedConversationId === null);
    assert.equal(descriptorReads, 1);
    assert.equal(useMessageStore.getState().messages[recoveryA], undefined);
    assert.equal(socketDeliveryReady(captureSession(), recoveryA), false);
});

test("recovery repeats room and policy checks when a block arrives during selection", async t => {
    const chat = useConversationStore.getState;
    chat().setSelectedConversationId(recoveryA);
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    let releaseDescriptor, blocked = false, roomChecks = 0, descriptorChecks = 0;
    const descriptorGate = new Promise(resolve => { releaseDescriptor = resolve; });
    mockHistoryAdapter(t, async config => {
        if (config.url === `/conversations/${recoveryA}`) {
            const canSend = !blocked;
            if (++descriptorChecks === 1) await descriptorGate;
            return historyResponse({ data: { ...recoveryRow(recoveryA), canSend } }, config);
        }
        if (config.url === "/users/blocked") return historyResponse(blocked ? [recoveryPeer] : [], config);
        return historyResponse(recoveryResponses(config), config);
    });
    const owner = createChatRecovery({ scope: captureSession(), connected: () => true, eligible: () => true,
        register: async () => {}, select: async id => {
            roomChecks++;
            return { ok: true, conversationId: id, canSend: !blocked };
        } });
    t.after(() => { owner.dispose(); releaseDescriptor(); });
    owner.transportChanged();
    await untilRecovery(() => descriptorChecks === 1);
    blocked = true;
    chat().addBlockedByMe(recoveryPeer._id);
    releaseDescriptor();
    await untilRecovery(() => connectivityStore.getState().recovery === "synchronized");
    assert.equal(roomChecks, 2);
    assert.equal(descriptorChecks, 2);
    assert.deepEqual(chat().blockedByMe, [recoveryPeer._id]);
    assert.equal(socketDeliveryReady(captureSession(), recoveryA), false);
});

test("rapid A B A delayed acknowledgments cannot restore obsolete delivery readiness", async t => {
    useConversationStore.setState({ selectedConversationId: recoveryA });
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    mockHistoryAdapter(t, async config => historyResponse(recoveryResponses(config), config));
    const pending = [];
    const owner = createChatRecovery({ scope: captureSession(), connected: () => true, eligible: () => true,
        register: async () => {}, select: id => new Promise(resolve => pending.push({ id, resolve })) });
    t.after(owner.dispose);
    owner.transportChanged(); await untilRecovery(() => pending.length === 1);
    useConversationStore.setState({ selectedConversationId: recoveryB }); await untilRecovery(() => pending.length === 2);
    useConversationStore.setState({ selectedConversationId: recoveryA }); await untilRecovery(() => pending.length === 3);
    for (const stale of pending.slice(0, 2)) stale.resolve({ ok: true, conversationId: stale.id, canSend: true });
    await nextTurn(); assert.equal(socketDeliveryReady(captureSession(), recoveryA), false);
    pending[2].resolve({ ok: true, conversationId: recoveryA, canSend: true });
    await untilRecovery(() => socketDeliveryReady(captureSession(), recoveryA));
    useConversationStore.setState({ selectedConversationId: null });
    await untilRecovery(() => pending.length === 4);
    assert.equal(pending[3].id, null);
    pending[3].resolve({ ok: true, conversationId: null, canSend: false });
    await untilRecovery(() => connectivityStore.getState().recovery === "synchronized");
    assert.equal(socketDeliveryReady(captureSession()), false);
});

test("REST-only recovery stays read-only and reconnect requires a new room and read pass", async t => {
    useConversationStore.setState({ selectedConversationId: recoveryA });
    let connected = false, selections = 0, reads = 0;
    mockHistoryAdapter(t, async config => { if (config.url === "/conversations/") reads++; return historyResponse(recoveryResponses(config), config); });
    const owner = createChatRecovery({ scope: captureSession(), connected: () => connected, eligible: () => true,
        register: async () => {}, select: async id => { selections++; return { ok: true, conversationId: id, canSend: true }; } });
    t.after(owner.dispose);
    owner.transportChanged();
    await untilRecovery(() => connectivityStore.getState().recovery === "synchronized");
    assert.equal(selections, 0); assert.equal(socketDeliveryReady(captureSession()), false);
    connected = true; connectivityStore.setState({ socket: "connected", connectionEpoch: 1 }); owner.transportChanged();
    await untilRecovery(() => socketDeliveryReady(captureSession(), recoveryA));
    assert.equal(selections, 1); assert.equal(reads, 2);
});

test("recovery stops after three failed automatic attempts and explicit retry safely resumes", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    t.mock.method(Math, "random", () => 0.5);
    let fail = true, passes = 0;
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    mockHistoryAdapter(t, async config => {
        if (config.url === "/conversations/") passes++;
        if (fail && config.url === "/users/blocked") throw httpFailure(503, { message: "blocked list unavailable" });
        return historyResponse(recoveryResponses(config), config);
    });
    const owner = createChatRecovery({ scope: captureSession(), connected: () => true, eligible: () => true,
        register: async () => {}, select: async id => ({ ok: true, conversationId: id, canSend: false }) });
    t.after(owner.dispose);
    owner.transportChanged();
    await untilRecovery(() => connectivityStore.getState().recoveryAttempts === 1);
    t.mock.timers.tick(1000); await untilRecovery(() => connectivityStore.getState().recoveryAttempts === 2);
    t.mock.timers.tick(2000); await untilRecovery(() => connectivityStore.getState().recoveryAttempts === 3);
    t.mock.timers.tick(120000); await nextTurn(); assert.equal(passes, 6);
    assert.equal(connectivityStore.getState().socket, "connected");
    fail = false; owner.retry(); await untilRecovery(() => connectivityStore.getState().recovery === "synchronized");
    assert.equal(passes, 7);
});

test("recovery rejects registration denial but permits authorized REST reads and never enables sending", async t => {
    useConversationStore.setState({ selectedConversationId: recoveryA });
    connectivityStore.setState({ socket: "connected", connectionEpoch: 1 });
    mockHistoryAdapter(t, async config => historyResponse(recoveryResponses(config), config));
    let selections = 0;
    const owner = createChatRecovery({ scope: captureSession(), connected: () => true, eligible: () => true,
        register: async () => { throw Error("ack timeout"); }, select: async () => { selections++; throw Error("unexpected"); } });
    t.after(owner.dispose); owner.transportChanged();
    await untilRecovery(() => connectivityStore.getState().recoveryAttempts === 1);
    assert.equal(selections, 0); assert.equal(socketDeliveryReady(captureSession(), recoveryA), false);
    assert.equal(useMessageStore.getState().messages[recoveryA].length, 1);
});

for (const removal of ["withdrawal", "private deletion"]) {
    test(`Delete Chat reconciliation discards a read crossing confirmed ${removal}`, async t => {
        const chat = useConversationStore.getState;
        const target = { conversationId: "A", lastMessageId: historyId(10), lastMessage: "hidden text", unreadCount: 2 };
        const other = { conversationId: "B", lastMessage: "unrelated", unreadCount: 3 };
        useConversationStore.setState({ conversations: [target, other] });
        const requests = controlledConversationRequests(t);
        const deleting = chat().deleteChatForUser("A");
        await nextTurn();
        requests[0].fail();
        await nextTurn();
        assert.equal(requests[1].method, "get");
        if (removal === "withdrawal") getHistory().markAsUnsent("A", target.lastMessageId);
        else {
            getHistory().removeMessage("A", target.lastMessageId);
            chat().invalidatePreview("A", target.lastMessageId);
        }
        requests[1].respond({ data: [target, other] });
        await nextTurn();
        assert.deepEqual(chat().conversations, [other]);
        assert.equal(requests[2].method, "get");
        requests[2].respond({ data: [{ ...target, lastMessage: null }, other] });
        await deleting;
        assert.deepEqual(chat().conversations, [{ ...target, lastMessage: null }, other]);
        assert.equal(requests.filter(request => request.method === "delete").length, 1);
    });
}

test("Delete Chat reconciliation preserves unrelated live ordering and unread changes", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "old", unreadCount: 2 };
    const b = { conversationId: "B", lastMessage: "old B", unreadCount: 4 };
    const c = { conversationId: "C", lastMessage: "old C", unreadCount: 5 };
    useConversationStore.setState({ conversations: [a, b, c] });
    const requests = controlledConversationRequests(t);
    const deleting = chat().deleteChatForUser("A");
    await nextTurn();
    requests[0].fail(403);
    await nextTurn();
    chat().updateConversationFromMessage({ conversationId: "C", _id: historyId(11), content: "live C", createdAt: "2026-12-15T00:00:00.000Z" });
    const live = chat().conversations[0];
    const recovered = { ...a, lastMessage: "fresh A", unreadCount: 1 };
    requests[1].respond({ data: [recovered, b, c] });
    await deleting;
    assert.deepEqual(chat().conversations, [live, recovered, b]);
    assert.equal(live.lastMessage, "live C");
    assert.equal(live.unreadCount, 6);
});

test("overlapping Delete Chat operations cannot restore another successfully deleted row", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "A" };
    const b = { conversationId: "B", lastMessage: "B" };
    useConversationStore.setState({ conversations: [a, b] });
    const requests = controlledConversationRequests(t);
    const deletingA = chat().deleteChatForUser("A");
    const deletingB = chat().deleteChatForUser("B");
    await nextTurn();
    requests[0].fail();
    await nextTurn();
    requests[1].respond({ success: true });
    await deletingB;
    requests[2].respond({ data: [a, b] });
    await nextTurn();
    assert.deepEqual(chat().conversations, []);
    requests[3].respond({ data: [a] });
    await deletingA;
    assert.deepEqual(chat().conversations, [a]);
});

test("a newer successful Delete Chat fences the previous reconciliation of the same row", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "A" };
    useConversationStore.setState({ conversations: [a] });
    const requests = controlledConversationRequests(t);
    const first = chat().deleteChatForUser("A");
    await nextTurn();
    requests[0].fail();
    await nextTurn();
    const second = chat().deleteChatForUser("A");
    await nextTurn();
    requests[2].respond({ success: true });
    await second;
    requests[1].respond({ data: [a] });
    await first;
    assert.deepEqual(chat().conversations, []);
    assert.deepEqual(chat().deleteIssues, {});
});

test("an in-flight conversation list cannot reopen a successful Delete Chat", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "A" };
    useConversationStore.setState({ conversations: [a] });
    const requests = controlledConversationRequests(t);
    const deleting = chat().deleteChatForUser("A");
    const reading = chat().fetchConversations();
    await nextTurn();
    requests[0].respond({ success: true });
    await deleting;
    requests[1].respond({ data: [a] });
    await reading;
    assert.deepEqual(chat().conversations, []);
    assert.equal(chat().isLoading, false);
});

test("normal list reads suppress pending Delete Chat rows and preserve overlapping live updates", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "A" };
    const b = { conversationId: "B", lastMessage: "B", unreadCount: 1 };
    useConversationStore.setState({ conversations: [a, b] });
    const requests = controlledConversationRequests(t);
    const deleting = chat().deleteChatForUser("A");
    const duplicate = chat().deleteChatForUser("A");
    const firstRead = chat().fetchConversations();
    await nextTurn();
    assert.equal(requests.length, 2);
    requests[1].respond({ data: [a, b] });
    await firstRead;
    assert.deepEqual(chat().conversations, [b]);
    const secondRead = chat().fetchConversations();
    await nextTurn();
    chat().updateConversationFromMessage({ conversationId: "B", _id: historyId(12), content: "live B" });
    const current = chat().conversations[0];
    requests[2].respond({ data: [a, b] });
    await secondRead;
    requests[0].respond({ success: true });
    await Promise.all([duplicate, deleting]);
    assert.deepEqual(chat().conversations, [current]);
    assert.equal(current.lastMessage, "live B");
    assert.equal(current.unreadCount, 2);
    assert.equal(requests.filter(request => request.method === "delete").length, 1);
});

test("two invalidated Delete Chat reads leave the result unresolved without mutation replay", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "A" };
    useConversationStore.setState({ conversations: [a] });
    const requests = controlledConversationRequests(t);
    const deleting = chat().deleteChatForUser("A");
    await nextTurn();
    requests[0].fail();
    await nextTurn();
    for (const index of [1, 2]) {
        getHistory().markAsUnsent("A", historyId(index));
        requests[index].respond({ data: [a] });
        await nextTurn();
    }
    await deleting;
    assert.deepEqual(chat().conversations, []);
    assert.match(chat().deleteIssues.A, /Unable to refresh/);
    assert.equal(requests.length, 3);
});

test("ambiguous Delete Chat and failed refresh retain unresolved state until an explicit read", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "old" };
    const b = { conversationId: "B", lastMessage: "untouched" };
    useConversationStore.setState({ conversations: [a, b] });
    const requests = controlledConversationRequests(t);
    const deleting = chat().deleteChatForUser("A");
    await nextTurn();
    requests[0].disconnect();
    await nextTurn();
    requests[1].fail();
    await deleting;
    assert.deepEqual(chat().conversations, [b]);
    assert.match(chat().deleteIssues.A, /outcome is unconfirmed.*Unable to refresh/);
    assert.equal(requests.length, 2);
    const read = chat().fetchConversations();
    await nextTurn();
    requests[2].respond({ data: [b] }); // server may have committed the deletion
    await read;
    assert.deepEqual(chat().conversations, [b]);
    assert.deepEqual(chat().deleteIssues, {});
    assert.equal(requests.filter(request => request.method === "delete").length, 1);
});

test("session replacement during Delete Chat reconciliation rejects obsolete content and errors", async t => {
    const chat = useConversationStore.getState;
    const a = { conversationId: "A", lastMessage: "old account" };
    useConversationStore.setState({ conversations: [a] });
    const requests = controlledConversationRequests(t);
    const deleting = chat().deleteChatForUser("A");
    await nextTurn();
    requests[0].fail();
    await nextTurn();
    terminateSession();
    activateFixture();
    const replacement = { conversationId: "B", lastMessage: "replacement" };
    useConversationStore.setState({ conversations: [replacement] });
    requests[1].respond({ data: [a] });
    await deleting;
    assert.deepEqual(chat().conversations, [replacement]);
    assert.deepEqual(chat().deleteIssues, {});
});
