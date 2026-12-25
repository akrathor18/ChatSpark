# Secure credential handoff deployment

## Configuration and availability gates

| Environment | Settings |
| --- | --- |
| Local Next.js | Use `npm run dev`, `NEXTAUTH_URL=http://localhost:3000`, `AUTH_BACKEND_URL=http://localhost:5000/api`, `NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:5000`, and separate server-only `API_PROXY_SECRET` and `OAUTH_EXCHANGE_SECRET`. The gateway treats local development as a loopback environment. Using the loopback IP for the socket endpoint keeps localhost cookies off that handshake because cookie scope is shared across ports on the same hostname. |
| Local Express | Set `CLIENT_URL=http://localhost:3000` and the same two environment-specific server secrets. Keep the existing JWT and database configuration. |
| Vercel server | Set `NEXTAUTH_URL` to the canonical HTTPS frontend, `AUTH_BACKEND_URL` to the Render HTTPS API base ending in `/api`, and both server secrets. Keep existing NextAuth and provider settings. Enable platform system environment variables and use the platform-supplied `x-vercel-forwarded-for`. Set public `NEXT_PUBLIC_SOCKET_URL` to the Render HTTPS origin. |
| Render | Set `CLIENT_URL` to the exact Vercel origin, without a path or trailing slash. Set both server secrets to match Vercel. Keep the existing JWT and database configuration. |

Generate two independent high-entropy secrets of at least 32 printable non-whitespace ASCII characters. Hold them only on trusted servers. Avoid recording gateway headers, cookies, OAuth responses, ticket payloads, or credential-bearing URLs in application and platform logs. OAuth uses a server-authenticated exchange with the existing provider verification policy.

### Local production build

Use the local settings above. From `client/`, run `npm run build`, then in PowerShell:

```powershell
$env:CHATSPARK_LOCAL_HTTP = '1'
npm start -- --hostname 127.0.0.1
```

Open `http://localhost:3000` to match `NEXTAUTH_URL` and Express's `CLIENT_URL`. Use the browser's localhost support for Secure cookies. Sign in explicitly to establish a fresh browser session, then verify that login and identity requests succeed. Use an unused test account to check registration. A request from a different origin must still be rejected.

`npm start` uses production mode. The server-only runtime opt-in permits HTTP only when both configured URLs are loopback and the runtime is outside Vercel. It also enables the local client IP fallback. Keep this variable out of hosted environments. `npm run dev` needs no opt-in.

### Avatar upload release gate

The application continues to allow a 5 MiB avatar. The gateway streams multipart bodies and preserves the boundary. A 5 MiB file plus multipart overhead exceeds the default Vercel Function limit of 4.5 MB. Vercel documents a 20 MiB public beta via `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1` with specific compute settings. Availability and enablement on the current project were not verified. Production release is blocked until the owner confirms that configuration and successfully uploads a full-size avatar in a deployment-like environment. No plan setting was enabled. If unavailable, seek separate approval for an origin-checked direct upload architecture or an explicit product change. [Vercel payload limit](https://vercel.com/docs/errors/function_payload_too_large)

## Cutover and rollback

1. Use a non-production deployment to verify provider callbacks, local and hosted credential login, the exact frontend origin, the public Render socket URL, the reported client IP, and full-size avatar uploads.
2. Confirm the socket ticket collection has a unique `hash` index and an `expiresAt` TTL index with `expireAfterSeconds: 0`. The collection contains ticket hashes and short-lived account/origin metadata. The existing OAuth binding and legacy unbound account policy remain in effect.
3. Configure Vercel and Render server settings before deploying. Coordinate deployment of Render's enforced gateway and ticket authentication with Next.js. Old clients cannot authenticate to the secured private backend and must reload and sign in again. Plan a short sign-in interruption if deployment cannot be coordinated.
4. Confirm browser Network and Storage show the host-only HttpOnly application cookie, JWT-free JSON and redirect locations, and single-use Socket.IO auth payloads. Credentials login, registration and OAuth establish the new cookie. Successful sign-in and sign-out clear legacy frontend-host `token` cookies within their scope. A Render-owned legacy cookie is ignored by the new browser protocol and expires independently.
5. Roll back to a release that preserves the gateway and secure handoff, or disable affected authentication and private routes until a compatible release is available. Do not restore the legacy JWT redirect or browser-facing token responses. Review previously issued JWTs separately if exposure is suspected. This change does not invalidate all previously issued JWTs or rotate credentials.

## Behavior and performance

- REST adds a Vercel Function invocation and an upstream network hop. Protected shells incur a browser round trip through the no-store identity endpoint to verify `/users/me`. Returning from OAuth and loading its destination can each verify identity. Measure both hops, authenticated page latency, message-history and conversation fetches, and function usage in preview before rollout. No production latency measurements were taken.
- Gateway requests carry a server-asserted IP after Vercel ingress validation. Render only uses it after verifying the appropriate gateway or OAuth secret. IP limits use IPv6 subnet handling, and ticket issuance is capped per verified account. Rate counters remain process-local and reset on restart or across instances.
- Socket.IO connects directly to Render over polling or WebSocket. Each new namespace connection adds a ticket request, MongoDB insertion, and atomic redemption. The ticket is valid for at most 30 seconds, capped by the session lifetime, and TTL deletion is asynchronous. The original verified session deadline is stored separately and enforced for established sockets. Older tickets without that deadline must be replaced by fresh issuance.
- The application cookie is cleared on confirmed logout or successful deletion. Failed gateway requests do not confirm cookie clearance. NextAuth sign-out remains separate. The client locks and resets private state before logout. Retained local denial survives refresh and browser restart. Connectivity restoration never retries logout. General JWT revocation remains deferred.
- Pending tickets can outlive a normal logout for their remaining short lifetime, while deleted accounts fail the existence check. The current socket adapter retains its multi-instance and concurrent deletion limitations.

Phase 2C.3 changes the private request contract. Deploy the gateway and Render together or expect old clients to reload and reauthenticate.


## Cross-tab isolation cutover and verification

Deploy gateway, browser and Express changes together. Existing credentials lack the new signed issuance and transition claims and require fresh sign-in. There is no database migration. The existing NextAuth secret must be available for the short-lived OAuth correlation cookie. Keep its value out of logs and browser code.

Include these cutover checks in [full release verification](../AGENTS.md#full-verification). Run the client and server Node suites. From `client/`, run `node test/protected-shell.integration.mjs` after a production build. With `CHROME_PATH` pointing to an installed Chromium executable, run `node test/browser-session.integration.mjs` for a disposable, loopback-only two-window and retained-profile test. It runs the actual browser coordinator against fixture identity responses. Its temporary browser profile is separate from the user's profile.

Before production, verify credentials and both real providers with disposable accounts, actual MongoDB and Socket.IO, multiple browsers, background suspension and genuine bfcache restoration. Inspect the first restored frame and ensure an old account cannot issue private actions. Test delayed cookie set/clear for A-to-B and A-to-A transitions. A late clear can still cause loss of the newer login. Browser/OS previews already captured outside the app cannot be erased. Confirm the existing avatar upload gate separately.
