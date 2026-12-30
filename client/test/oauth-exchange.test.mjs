import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import ts from "typescript";

// Next.js supplies the server-only marker. Run the same helper body under Node.
function moduleUrl(path, rewrite = source => source) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8").replace('import "server-only";', "");
    const { outputText } = ts.transpileModule(rewrite(source), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    return "data:text/javascript;base64," + Buffer.from(outputText).toString("base64");
}
const { exchangeOAuthIdentity } = await import(moduleUrl("../app/api/auth/[...nextauth]/oauth-exchange.ts",
    source => source.replace("@/lib/server/local-http", moduleUrl("../lib/server/local-http.ts"))));
const { logOAuthError } = await import(moduleUrl("../app/api/auth/[...nextauth]/oauth-diagnostics.ts"));

const base = "https://backend.example.test/api";
const secret = "fixture-server-only-secret-long-enough";
const transitionId = "80390f2b-2da2-4d1d-b7ba-97d7ed1c331f";
const user = { name: "Fixture", email: "different@example.test", image: null };
const google = { provider: "google", providerAccountId: "google_fixture_100" };
const googleClaims = { sub: google.providerAccountId, email_verified: true, email: "fixture@example.test" };
const github = { provider: "github", providerAccountId: "102", access_token: "fixture-github-token" };

test("OAuth diagnostics emit only allowlisted categories and codes", t => {
    const logged = t.mock.method(console, "error", () => {});
    const callback = "OAUTH_CALLBACK_ERROR";
    const privateData = "token=fixture-token; email=fixture@example.test; cookie=fixture-cookie; secret=fixture-secret";
    for (const [code, message, frame, stage, category, reason] of [
        ["OAUTH_CALLBACK_HANDLER_ERROR", "access_denied", "", "authorization", "provider_response", "ACCESS_DENIED"],
        ["OAUTH_CALLBACK_HANDLER_ERROR", privateData, "", "authorization", "provider_response", "OTHER"],
        [callback, "State cookie was missing.", "", "state", "validation", "STATE_CHECK_FAILED"],
        [callback, "State value could not be parsed.", "", "state", "validation", "STATE_CHECK_FAILED"],
        [callback, "state missing from the response", "", "state", "validation", "STATE_CHECK_FAILED"],
        [callback, "state mismatch, expected " + privateData, "", "state", "validation", "STATE_CHECK_FAILED"],
        [callback, "PKCE code_verifier cookie was missing.", "", "pkce", "validation", "VERIFIER_COOKIE_INVALID"],
        [callback, "PKCE code_verifier value could not be parsed.", "", "pkce", "validation", "VERIFIER_COOKIE_INVALID"],
        [callback, "incorrect_client_credentials (" + privateData + ")", "Client.grant", "token_exchange", "exchange_failed", "CLIENT_REJECTED"],
        [callback, "bad_verification_code", "Client.grant", "token_exchange", "exchange_failed", "CODE_REJECTED"],
        [callback, "redirect_uri_mismatch", "Client.grant", "token_exchange", "exchange_failed", "REDIRECT_REJECTED"],
        [callback, privateData, "Client.grant", "token_exchange", "exchange_failed", "OTHER"],
        [callback, privateData, "Client.userinfo", "userinfo", "request_failed", "OTHER"],
        [callback, "Cannot read properties of undefined (reading 'email')", "next-auth/providers/github.js:40:12", "userinfo", "email_fallback", "EMAIL_ENTRY_MISSING"],
        [callback, "Cannot read properties of undefined (reading 'email')", "", "callback", "unclassified", "OTHER"],
        [callback, privateData, "", "callback", "unclassified", "OTHER"],
    ]) {
        logOAuthError(code, {
            providerId: "github", error: { message, stack: frame + "\n" + privateData }, details: privateData,
        });
        assert.deepEqual(logged.mock.calls.at(-1).arguments, [
            "NextAuth error", { provider: "github", code, stage, category, reason },
        ]);
    }
    for (const [code, metadata, expected] of [
        [callback, new Error(privateData), callback],
        [callback, { providerId: privateData }, callback],
        ["OAUTH_PARSE_PROFILE_ERROR", { OAuthProfile: privateData }, "OAUTH_PARSE_PROFILE_ERROR"],
        [privateData, { providerId: "github" }, "OTHER"],
    ]) {
        logOAuthError(code, metadata);
        assert.deepEqual(logged.mock.calls.at(-1).arguments, ["NextAuth error", { code: expected }]);
    }
});

beforeEach(t => {
    const previous = { url: process.env.AUTH_BACKEND_URL, secret: process.env.OAUTH_EXCHANGE_SECRET };
    process.env.AUTH_BACKEND_URL = base;
    process.env.OAUTH_EXCHANGE_SECRET = secret;
    t.after(() => {
        for (const [name, value] of [["AUTH_BACKEND_URL", previous.url], ["OAUTH_EXCHANGE_SECRET", previous.secret]]) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });
});

function checkExchange(url, options, expectedIdentity) {
    assert.equal(String(url), `${base}/auth/oauth`);
    assert.equal(options.headers["X-OAuth-Exchange-Secret"], secret);
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    const identity = JSON.parse(options.body);
    assert.deepEqual(identity, { ...expectedIdentity, transitionId, emailVerified: true, name: user.name, image: user.image });
    assert.ok(!options.body.includes(secret));
    return Response.json({ token: "backend-token-fixture" });
}

test("Google exchange uses authenticated subject and verified claim email", async t => {
    t.mock.method(globalThis, "fetch", async (url, options) => checkExchange(url, options, {
        provider: "google", providerAccountId: google.providerAccountId, email: googleClaims.email,
    }));
    assert.equal(await exchangeOAuthIdentity(google, googleClaims, user, "192.0.2.1", transitionId), "backend-token-fixture");
});

test("GitHub exchange uses matching stable ID and an explicitly verified provider email", async t => {
    const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => {
        if (String(url) === "https://api.github.com/user/emails") {
            assert.equal(options.headers.Authorization, "Bearer fixture-github-token");
            assert.equal(options.headers["X-OAuth-Exchange-Secret"], undefined);
            return Response.json([
                { email: "unverified@example.test", primary: true, verified: false },
                { email: "verified@example.test", primary: false, verified: true },
            ]);
        }
        return checkExchange(url, options, {
            provider: "github", providerAccountId: "102", email: "verified@example.test",
        });
    });
    assert.equal(await exchangeOAuthIdentity(github, { id: 102 }, user, "192.0.2.1", transitionId), "backend-token-fixture");
    assert.equal(fetchMock.mock.callCount(), 2);
});

test("local production OAuth uses the opted-in loopback destination", async t => {
    const localBase = "http://localhost:5000/api";
    const env = { ...process.env, NODE_ENV: "production", VERCEL: "",
        NEXTAUTH_URL: "http://localhost:3000", AUTH_BACKEND_URL: localBase };
    delete env.CHATSPARK_LOCAL_HTTP;
    t.mock.property(process, "env", env);
    const called = t.mock.method(globalThis, "fetch", async url => {
        assert.equal(url.href, localBase + "/auth/oauth");
        return Response.json({ token: "backend-token-fixture" });
    });
    const exchange = () => exchangeOAuthIdentity(google, googleClaims, user, "127.0.0.1", transitionId);
    await assert.rejects(exchange(), /exchange is unavailable/);
    process.env.CHATSPARK_LOCAL_HTTP = "1";
    assert.equal(await exchange(), "backend-token-fixture");
    assert.equal(called.mock.callCount(), 1);
});

test("missing config and unverified or mismatched claims never reach Render", async t => {
    const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json([
        { email: "unverified@example.test", primary: true, verified: false },
    ]));
    delete process.env.OAUTH_EXCHANGE_SECRET;
    await assert.rejects(exchangeOAuthIdentity(google, googleClaims, user, "192.0.2.1", transitionId), /exchange is unavailable/);
    process.env.OAUTH_EXCHANGE_SECRET = secret;
    process.env.AUTH_BACKEND_URL = "http://insecure.example.test/api";
    await assert.rejects(exchangeOAuthIdentity(google, googleClaims, user, "192.0.2.1", transitionId), /exchange is unavailable/);
    process.env.AUTH_BACKEND_URL = base;
    await assert.rejects(exchangeOAuthIdentity(google, { ...googleClaims, email_verified: false }, user, "192.0.2.1", transitionId), /could not be verified/);
    await assert.rejects(exchangeOAuthIdentity(google, { ...googleClaims, sub: "other" }, user, "192.0.2.1", transitionId), /could not be verified/);
    await assert.rejects(exchangeOAuthIdentity(github, { id: 103 }, user, "192.0.2.1", transitionId), /could not be verified/);
    assert.equal(fetchMock.mock.callCount(), 0);
    await assert.rejects(exchangeOAuthIdentity(github, { id: 102 }, user, "192.0.2.1", transitionId), /could not be verified/);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(fetchMock.mock.calls[0].arguments[0], "https://api.github.com/user/emails");
});
