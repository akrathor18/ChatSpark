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
const { acceptVerifiedAccount, captureSession, sessionStore, terminateSession, beginCredentialTransition } =
    await import("../lib/session.ts");
const accountId = "123456789012345678901234";
const activateFixture = () => {
    sessionStore.setState(sessionStore.getInitialState(), true);
    acceptVerifiedAccount(accountId);
};
beforeEach(activateFixture);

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

test("failed optimistic chat deletion restores the conversation", async t => {
    t.mock.method(console, "error", () => {});
    const previous = { conversationId: "fixture" };
    useConversationStore.setState({ conversations: [previous] });
    let optimisticConversations;
    api.defaults.adapter = async () => {
        optimisticConversations = useConversationStore.getState().conversations;
        throw httpFailure(503, { message: "Service unavailable" });
    };
    await useConversationStore.getState().deleteChatForUser("fixture");
    assert.deepEqual(optimisticConversations, []);
    assert.deepEqual(useConversationStore.getState().conversations, [previous]);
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
    const transition = beginCredentialTransition();
    assert.equal(stateOnAbort, "locked");
    assert.equal(transition.accountId, accountId);
    assert.deepEqual(useMessageStore.getState().messages, {});
    assert.equal(useMessageStore.getState().isLoading, false);
    transition.finish("Sign-out unconfirmed", true);
    acceptVerifiedAccount(accountId);
    assert.equal(sessionStore.getState().status, "locked");
    assert.equal(beginCredentialTransition(), null);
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
    assert.match(sessionStore.getState().notice, /could not be confirmed/);
    assert.equal(useAuthStore.getState().isLoading, false);
});
