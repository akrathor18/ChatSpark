# Offline implementation progress

| Phase | Status |
| --- | --- |
| Phase 2D.3–2D.4 | Accepted. Authoritative recovery and delivery readiness are in `bb686b1`. |
| Phase 3 | Implemented in `4d56e24`. Stable keyed sends, canonical confirmation and atomic summary writes. |
| Phase 4 | Implemented in `ee1ff6a`. Session-owned IndexedDB, version 1 metadata schema and partition cleanup. |
| Phase 5 | Implemented and verified locally. Encrypted read-only chat snapshots and interrupted cleanup. |
| Phase 6 | Implemented; focused and comprehensive verification status recorded below. |
| Phase 7 | Implemented locally; comprehensive verification results recorded below. |

## Phase 5 scope

Phase 5 implements the approved [private cache policy](DECISIONS.md#local-browser-storage-and-offline-authorization-policy). The chat screen uses the existing history, conversation list and session verification endpoints to authorize a single explicitly saved encrypted snapshot and renders it separately from live chat. Reconnection discards it and reuses the existing authorization and history recovery flow. Offline reload fails closed because the ephemeral decryption key and verified document continuity do not survive reload.

The browser records an opaque purge marker before retiring a known transition. It retries marked cleanup after reload or a later session reconciliation. A marker alone cannot authorize deleting the current partition. Cleanup requires targeted durable denial or evidence that the browser has moved past that transition. One IndexedDB transaction clears the marked rows across the stores. Storage failure leaves the marker for another attempt without delaying logout.

Final verification passed for 74 client and 38 server Node tests, both production builds, standalone TypeScript, focused ESLint, the protected-shell integration, Chromium cross-tab and IndexedDB checks (8/8), Chromium history and snapshot checks (6/6), and `git diff --check`. Chromium verified opt-in, encrypted storage, the 24-hour cutoff, cross-tab invalidation, withdrawal reconciliation and concealment after session denial. Focused ESLint reported seven existing warnings and no errors.

## Phase 6 durable message delivery

The outbox has a separate server-protected HKDF key. It is recoverable only online with the exact verified account, credential issuance and eligible browser transition. Key bytes remain in browser memory. IndexedDB stores authenticated ciphertext plus bounded queue metadata and uses strict read/write transaction durability. The key expires with the issuing credential; online logout retires its server scope before cookie clearing. Local logout/replacement immediately fences the partition. Expired, denied or unrecoverable items are clearly marked and ciphertext is cleared when recovery is no longer allowed. [Storage policy](DECISIONS.md#phase-6-outbox-key-decision)

Implemented contract:

1. The composer persists `queued` before clearing its draft; storage errors retain the draft. Existing stable `clientMessageId` survives retries and ambiguous confirmations.
2. A per-transition Web Lock prevents cross-tab duplicate processing. Delivery rechecks local session ownership before every step and server-side auth, membership, blocking, conversation deletion and reply visibility before persistence.
3. The worker writes `sending`, replays through `/messages/outbox`, then confirms from the canonical viewer-specific HTTP response and clears ciphertext on success. Only first persistence broadcasts. Retryable/ambiguous failures use bounded backoff; stale sessions cannot replay.
4. The separate message composer is available for a previously authorized target during the live-document offline snapshot state only after the outbox key is provisioned. Snapshot content remains read-only and uses its original independent ephemeral key.

Server deployment must set `OUTBOX_KEY_SECRET` to a stable random 32-byte hex value and provision the `OutboxSession.expiresAt_1` TTL index before enabling the feature. Back up the secret via existing server-secret controls; never put it in client configuration or MongoDB. Rotating or losing it before queue expiry makes pending entries unrecoverable. Runtime authorization also checks credential expiration directly. No production configuration or index was changed. The separate populated-collection message idempotency index verification remains a production blocker.

Verification passed: 75/75 client Node tests and 42/42 server Node tests; client production build and standalone TypeScript; server production build; focused ESLint on modified application files (0 errors, 6 existing warnings); Chromium browser-session/IndexedDB/history/outbox fixtures (14/14); built protected-shell integration (1/1); and `git diff --check`. Chromium covered session replacement, interrupted cleanup, storage unavailability, version upgrades, encrypted enqueue, replay after reconnect, stable client ID and ciphertext cleanup. The repository-wide lint attempt was stopped before completion and is not counted as passed; the production build's lint/type phase completed with the existing unused import and disable-directive warnings. Earlier Phase 5 checks were not repeated except where Phase 6 changed the related fixture.

## Phase 7 automatic synchronization

Phase 7 composes the existing reconnect scheduler, chat recovery owner, conversation/message stores and durable outbox. Private live chat remains concealed after initial load, offline return or socket reconnection until the recovery owner refreshes the current conversation list, selected descriptor, latest history, profile and block policy. A normal conversation selection keeps the existing composer mounted and disables sending while its selection read is in flight. Reconnect recovery reconciles current server history and conversation summaries; it does not replay socket mutations.

The outbox worker waits for browser availability and a completed recovery pass before replay. Every replay still checks local ownership and is independently authorized by the server. The outbox lock, stable ID, bounded retry and canonical HTTP confirmation remain authoritative for duplicate prevention. Edits, withdrawals, private deletions and membership changes reconcile from the authorized history, list and descriptor reads; loaded older pages are fetched from the server when revisited. Interrupted recovery remains incomplete and offers an explicit retry. No service worker, background synchronization, or additional private message cache is added.

Verification passed: client Node suite 75/75; server Node suite 42/42; client and server production builds; standalone client TypeScript; focused ESLint (0 errors, 3 existing unused-disable warnings); Chromium cross-tab/session/IndexedDB and five-run history/synchronization fixture (14/14); built protected-shell integration (1/1); and `git diff --check`. The focused one-run delayed-recovery fixture also passed during development. A standalone TypeScript attempt overlapped Next.js type generation and failed on temporarily missing `.next/types`; the sequential rerun after the client build passed. No production deployment was performed.

The client build reports the existing unused `Gavel` import and three unused disable directives. The modified screen's three warnings are not Phase 7 failures.

## Local acceptance and troubleshooting

- Tab visibility changes conceal the private surface while hidden and check durable browser eligibility before showing it again. They preserve the current verified session and mounted chat when the account and issuance still match. Logout, replacement, expiration and a persisted page departure still fence the old session. An older verification can run in the background on focus.
- An uncertain socket send checks the latest authorized history for the same sender and client message ID. The client only replaces a matching optimistic row and leaves pagination intact. A missing match leaves delivery unconfirmed. Reconnect and later history reads can still reconcile it without resubmission.
- In DevTools Network, check the status and error code of `POST /api/gateway/auth/outbox-key`. Never copy a successful response body. `503 OUTBOX_UNCONFIGURED` means the running Express process lacks a valid 64-hex `OUTBOX_KEY_SECRET`. Confirm the server loaded the intended environment and restart it with the existing secret. `403 OUTBOX_SESSION_UNAVAILABLE` means the credential scope is retired or expired. Other failures require checking the authenticated gateway and the server's MongoDB access to `outboxsessions`. The TTL index controls cleanup and the partial unique message index is enforced at send time, where `MESSAGE_INDEX_UNAVAILABLE` indicates the delivery index gate failed. A temporary provisioning failure leaves recoverable queued ciphertext intact.

Acceptance regression checks passed for seven focused Node cases, the client build and its type/lint check, the built protected shell, and one Chromium chat fixture run. Chromium exercised visibility changes, retained draft and scroll, lost confirmation, snapshot menu and retirement, key provisioning after a simulated 503, and canonical outbox delivery. The fixture uses synthetic responses. The live authenticated key endpoint remains unverified.

## Production rollout readiness

The populated-collection verification passed on disposable Linux MongoDB 8.0.40. The fixture verified legacy records and the conversation summary stayed unchanged, sender-scoped duplicate rejection worked, and the TTL index removed an expired outbox scope while retaining an active scope. The read-only acceptance check found `outboxsessions.expiresAt_1` present and `messages.unique_message_sender_client_id` absent on the configured database. Confirm the target and obtain approval before index installation, or point local acceptance at an isolated database with both indexes. See the [production rollout runbook](OFFLINE_PRODUCTION_ROLLOUT.md).

## Production Socket.IO reconnect incident

On 2026-12-31, public probes to `https://chatspark-dev.vercel.app/socket.io/?EIO=4&transport=polling` reproduced the reported 308 redirect. The redirected request returned HTTP 200 with HTML and `X-Matched-Path: /[username]`. Direct polling on the Render origin returned HTTP 200 with an Engine.IO open packet, the expected CORS origin and a WebSocket upgrade option. Render returned 404 without the trailing slash. The redirect identifies a request that reached frontend routing, where the HTML response cannot open Engine.IO. The earlier HTTP 201 ticket response only established issuance. The socket owner retried and requested a new ticket each time, while authorized REST recovery could still populate history.

Chat now gets its socket origin from the runtime `AUTH_BACKEND_URL` validated by the API gateway. The direct Engine.IO path retains its trailing slash, polling and WebSocket upgrade. The connection owner allows up to five consecutive failures, with exponential backoff and any server retry delay, then exposes Retry. A successful connection that stays up for 30 seconds resets the failure history. Recovery retains its three-attempt limit and releases its active lock at the 30-second deadline. Late responses remain fenced by session, epoch and selection ownership. Sending and durable replay wait for a registered connection and current room and data synchronization.

The first production-build browser run caught an outbox POST while a recovery history response was held. Returning online now invalidates old readiness in the same store update that marks the browser available. Replay checks for a synchronized, connected epoch before and after acquiring the outbox lock and preparing a dispatch.

Chromium also exercised repeated offline transitions. Engine.IO closes the active transport on the browser's offline event for non-localhost hosts. Those closures now clear the previous connection's failure count so each return online can reconnect automatically.

Final verification passed 13 focused client and 4 focused server Node checks, both production builds, standalone client TypeScript, focused ESLint, 2 built protected-shell checks, and 12 scoped Chromium checks. The production build reproduced the 308-to-HTML sequence on the frontend and connected directly to a separate polling backend. Chromium verified recovery after a missing registration acknowledgement, a fresh polling connection after disconnect, held-history replay gating, queued delivery and confirmation, snapshot withdrawal, and cross-tab isolation. The history anchor moved 0.75 px. Cold-start behavior was simulated. Signed-in hosted acceptance remains pending.
