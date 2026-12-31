# ChatSpark — Architecture

## Baseline and evidence

This document is based on the supplied source snapshot. Source files take precedence over this description if they diverge.

## Frontend architecture

The frontend is a Next.js App Router application under `client/app/`.

### Route groups visible in the source tree

- `app/(auth)/`: sign-in, sign-up, onboarding, forgot-password, reset-password.
- `app/(legal)/`: privacy and terms pages.
- `app/(protected)/`: chat and profile pages.
- `app/(user)/[username]/`: public profile page.
- `app/api/auth/`: NextAuth route and token-sync route.

### Feature modules

`client/features/` contains domain-oriented modules:

- `chat/`: components, container, hook, API services, Zustand stores, and utilities.
- `profile/`: settings/profile components, container, hook, service, store, and types.
- `user/`: public-profile components, hook, service, and store.

Shared concerns include:

- `client/api/axios.ts` calls the same-origin Next.js gateway. Next verifies identity against Render through a dedicated no-store endpoint and holds the backend JWT in a server-set HttpOnly cookie. See [credential handoff deployment](CREDENTIAL_HANDOFF_DEPLOYMENT.md).
- `client/lib/socket.ts`: session-owned Socket.IO client using single-use tickets and a bounded reconnect scheduler.
- `client/store/`: global auth and user stores.

### Chat message flow (observed)

1. `useChatSocket` obtains the socket owned by the current session generation through `getSocket()`.
2. On socket connect, it emits `register_user` and `get_online_users`.
3. Each outgoing operation gets a UUID `clientMessageId`. The chat hook retains it for retries of a draft that the socket rejected before dispatch. The REST helper accepts an existing submission ID for an explicit retry.
4. REST and Socket.IO both use `createMessage`. A keyed send atomically commits the encrypted message and conversation summary. Socket delivery is emitted after commit with viewer-specific reply projection. The REST path keeps its HTTP response semantics and returns 201 for creation or 200 for an identical retry.
5. The initiating socket receives a sender-only `message_confirmed` on a successful duplicate. A canonical message ID, sender's `clientMessageId`, and legacy `tempId` support optimistic reconciliation. A duplicate confirmation can settle a matching pending row. A fresh authorized history page can also confirm an uncertain send. Durable outbox replay uses the separate flow below.

### Settings and chat presentation

Settings switches between Profile, Notifications, Privacy and Security at `/profile`. Dirty profile and password fields survive category changes and trigger a prompt on navigation away. Avatar changes and supported preferences use their existing independent writes.

Chat uses a split workspace from 768 CSS pixels and separate list and conversation views below that width. Text drafts and reading positions are held in the mounted chat UI by conversation. A returned reading position can be restored when its anchor row is in the loaded history. The starter panel requires synchronized, authorized history and a successful empty response. The session and reconnect gates still control access to private chat.

The chat workspace follows the visual viewport for keyboard resizing. Reconnect feedback is a compact panel over the masked workspace. Private content and menus remain hidden until authorization finishes. The same panel presents an explicitly saved offline snapshot and the existing offline queue when allowed.

Live message rows render plain text and HTTP links directly. Markdown and code highlighting load on demand. Code-shaped unfenced text is classified once per visible row and content revision with selected Highlight.js grammars. Unsupported fenced languages remain readable and copyable as plain code. Deferred rendering stays inside the existing row and private session boundary.

The chat screen maps the selected conversation's message array. The chat container subscribes to selected history and typing state and can skip renders when a sidebar update leaves its inputs unchanged.

The Node test runner drives Chromium over DevTools in `client/test/browser-session.integration.mjs`. After building the client, set `CHROME_PATH` and `CHATSPARK_UI_BROWSER=1`, then run `node --test --test-name-pattern "visible message anchored" test/browser-session.integration.mjs` from `client/`. Optionally set `CHATSPARK_UI_SCREENSHOTS` to a local output directory.

### IndexedDB foundation

`client/lib/offline-storage.ts` opens the database on demand. Its typed API initializes the schema, reads metadata by key, and commits batches of puts and deletes across stores. A batch resolves after commit. Browser denial, blocked upgrades, newer schemas, quota failures and transaction aborts return a storage failure without changing online authentication.

The browser session coordinator remains the authority. Each operation requires the current verified account, issuance, document generation, signal and durable transition eligibility. IndexedDB records use the account and the opaque local transition UUID as a partition key. Session termination aborts in-flight operations and a second ownership check discards stale results. Once a logout, account deletion or a credential replacement retires the current transition, the coordinator requests cleanup of that partition. A delayed cleanup targets only that transition. Initialization also removes older partitions for the verified account. Local durable denial is independent of the cleanup result.

When a cleanup is interrupted, the next document can resume it from an opaque localStorage transition marker. The cleanup checks that the marker's transition is no longer the browser's current transition or has been specifically denied. It rechecks before deleting matching IndexedDB rows and removes the marker after commit.

The chat screen saves a snapshot only after an explicit user action. It fetches the latest authorized history page and confirms the conversation is still on the authorized first sidebar page. It stores at most 50 message texts and minimal display metadata with a 1 MiB payload limit. A read-only panel in the chat layout opens the snapshot within the verified document and original authorization deadline. Reconnection discards it and reruns the authoritative chat recovery flow. Withdrawal, edit, access and delete observations retire the snapshot both locally and in other tabs through an opaque revision marker. Reload or document lock destroys the in-memory key.

Phase 6 adds a separate durable outgoing queue in the existing `outbox` store. Before offline use, the authenticated browser provisions a server-derived key bound to the exact account, durable transition and credential issuance. A non-extractable AES-GCM key stays in memory; IndexedDB contains ciphertext, IV and queue metadata only. The composer clears only after a strict-durability queued transaction commits. A Web Lock serializes workers across tabs. Reconnection replays eligible items through the authenticated outbox HTTP route; the server revalidates the session scope, current conversation membership, blocking, deletion and reply visibility and uses message idempotency. Canonical HTTP responses reconcile optimistic sends; only new messages broadcast. Ambiguous failures retain the same UUID and retry with bounded backoff. Expired/retired scopes cannot deliver and UI labels items as unrecoverable. Online logout retires server scope before clearing the cookie; offline logout is enforced by durable browser denial and partition cleanup.

Phase 7 uses the existing chat recovery owner as the reconnect synchronization barrier. Initial private chat and any state crossing offline return or a socket connection epoch stay hidden until fresh conversation-list, selected-descriptor, history and block-policy reads complete under the current session owner. Profile and presence refresh independently. The composer uses the verified session account ID and the current acknowledged room, with outbox key provisioning reserved for queued delivery. Initial session authorization shows an identity-free chat skeleton. Reconnect recovery keeps the chat mounted and masks private content and menus until refresh completes. Ordinary selection recovery keeps the composer mounted with sending disabled. The outbox worker waits for browser availability and synchronized recovery before replay; the server independently rechecks authorization on every message. Current server history and summaries reconcile messages, edits, withdrawals, private deletions and conversation state. If recovery fails, stale chat stays hidden, queued delivery waits, and the user can retry. No mutations are automatically replayed beyond the Phase 6 message outbox.

## Frontend API errors

The shared Axios client unwraps successful responses to `response.data` and normalizes failures to `ApiError`. Its fields are `message`, `kind`, optional `status` and `backendCode`, optional `retryAfterMs`, and `transient`. Use `isApiError` to narrow an unknown catch value and `getApiErrorMessage` when writing user-facing string state. Rethrow the same error when the caller needs its metadata.

An HTTP 401 still calls the existing token-cookie cleanup and redirects browser requests to `/sign-in`. Cancellation, timeout, network failure, and HTTP failures have separate classifications.

## Backend architecture

The backend is an Express application bootstrapped in `server/src/index.ts`.

### HTTP request flow

The intended and observed layering is:

`Route → Middleware → Controller → Service → Model`

- Routes bind URL/methods and middleware.
- Middleware handles authentication, rate limiting, uploads, and errors.
- Controllers parse request data and send HTTP responses.
- Services implement business logic and database operations.
- Mongoose models define persisted documents.

### Backend folders

- `config/`: database and Cloudinary configuration.
- `controllers/`: auth, conversation, message, and user controllers.
- `middlewares/`: authentication, error handling, rate limiting, and upload handling.
- `models/`: user, conversation, conversation-member, and message schemas.
- `routes/`: auth, conversation, message, and user routes.
- `services/`: auth, block, conversation, message, user, and username validation logic.
- `socket/`: connection authentication, handlers, rate limiter, and an `events.ts` file.
- `utils/`: application errors, JWT, mail, username, and encryption helpers.
- `lib/crypto/`: additional encrypt/decrypt/key-manager files.

### Server startup

`server/src/index.ts` creates the Express app and HTTP server, configures cookie parsing, JSON body parsing, CORS with credentials, Socket.IO, health/root endpoints, a general API rate limiter, and the API routers. It then initializes Socket.IO and listens on port `5000`.

The database module connects to MongoDB using `MONGO_URI` and sets the database name to `chatspark`.

## Authentication architecture (observed)

- Credentials registration/login and OAuth login are handled by backend auth routes and services.
- The Next.js server sets a host-only HttpOnly application cookie with SameSite=Lax and Secure in production.
- HTTP auth middleware verifies the `token` JWT and checks that the account still exists.
- Sign-in and sign-up withhold their forms until initial browser session reconciliation. The verified browser session redirects signed-in visitors to chat or onboarding. Middleware and server layouts cannot see a browser-only offline logout denial, so the backend cookie alone cannot decide guest routing. Locked protected pages redirect to sign-in once initial session reconciliation settles. Password recovery and public routes remain available.
- The NextAuth server callback verifies provider identity and calls the authenticated OAuth exchange. Existing OAuth users resolve through the stable provider binding. A state-bound callback fixes its destination to the application handoff before exchange. The returning document verifies the issued cookie and pending browser transition before protected routes open. See [authentication security deployment](AUTH_SECURITY_DEPLOYMENT.md) for configuration and legacy account handling.
- Socket.IO middleware consumes a connection ticket, verifies account existence, and stores the verified user ID on `socket.data.userId`.
- The request-local NextAuth callback establishes the application cookie and redirects to a fixed same-origin completion route.

## Client session lifecycle

Chat, profile, and onboarding serve a neutral shell. Middleware can redirect a missing cookie. Once local eligibility is established, the browser requests `/api/auth/identity`. Next forwards the HttpOnly application cookie to Render's `/users/me` and returns only the verified account ID, onboarding flag, issuance reference and transition ID. The browser rechecks durable state before mounting the generation-keyed subtree. This adds a browser round trip on protected cold loads. Cached HTML and RSC contain no private identity props.

The document's Zustand session owns private access, cancellation, resets and socket disposal. The root browser adapter reads the origin's versioned localStorage head and separate denial records. BroadcastChannel and storage events wake the same reconciliation function. A denial locks before credential I/O. Positive commits require a Web Lock, matching intent and backend verification. Tab hiding conceals the live UI without terminating its generation and retires the separately saved offline snapshot. Page departure still terminates the generation. On focus, the browser checks durable eligibility before revealing the live UI and can reverify an older identity in the background. A confirmed mismatch terminates the old generation.

Private requests, including logout, deletion and ticket issuance, carry `X-ChatSpark-Expected-Account` and `X-ChatSpark-Expected-Issuance`. The gateway validates their syntax and Express compares them to signed claims before admitting the request. Account mismatch returns `409 ACCOUNT_MISMATCH`. A missing or mismatching issuance returns `409 ISSUANCE_MISMATCH`. Each credential JWT has an independently generated jti and an explicit transition ID. Public DTOs and the server-only identity lookup use separate contracts.

Authentication failures use `AUTH_MISSING`, `AUTH_EXPIRED`, `AUTH_INVALID`, or `AUTH_ACCOUNT_DELETED`. Ordinary permission errors and `403 CSRF_REJECTED` do not terminate the session. Authentication service unavailability returns `503 AUTH_UNAVAILABLE`; transport errors also remain distinct.

## Conversation authorization

REST message and conversation mutations and socket chat events verify current conversation membership using the authenticated user ID. Message-ID operations authorize against the stored parent conversation. Missing and inaccessible resources share the same HTTP 404 response. Malformed resource IDs return HTTP 400.

## Persistence and encryption

- MongoDB documents are defined with Mongoose.
- `message.service.ts` encrypts message text using `server/src/utils/encryption.ts` before storing it.
- The same service decrypts message content before returning it to the client.
- Viewer-specific serializers decrypt persisted message content before HTTP or socket delivery.
- Conversation `lastMessage` previews are stored as JSON-encoded encrypted payloads by `encryptToJson`.

Important: the supplied source contains more than one crypto implementation path (`utils/encryption.ts` and `lib/crypto/*`). Inspect call sites and key formats before modifying encryption. Do not assume all crypto files are active or interchangeable.

## Realtime architecture

- Socket.IO server is attached to the HTTP server.
- Every connection is authenticated before `registerHandlers` is called.
- A connected client registers into a personal room named `user_<userId>`.
- A conversation member can join a room named by the conversation ID after a membership check.
- Presence is tracked in an in-memory `Map` keyed by user ID with a set of socket IDs and privacy settings.
- Conversation participants disclose `lastSeen` only when the authenticated viewer and participant have an established `showOnlineStatus: true` setting. The list and create/existing conversation readers each add one narrow viewer lookup and extend existing participant population by one policy field. Hidden or unavailable timestamps are omitted from JSON; participant settings remain internal. The public username profile uses the subject's public opt-in, withholds hidden timestamps and returns `isOnline: false` when hidden. Search summaries carry no presence fields. Conversation reads replace retained timestamps by participant ID across all current summaries, the selected user and socket-derived timestamp state, including clearing an omitted value.
- Message Info is mounted for one canonical conversation/message and opening identity. Selection changes, withdrawal, private removal, dismissal and session termination invalidate the opening. Its request combines the session and opening abort signals, verifies ownership before publishing either success or failure, and rejects mismatched response IDs. A new dialog starts with its own loading state.
- Message sends, edits, and unsends resolve eligible sockets from conversation and/or personal rooms and filter them by database membership before delivery. A socket left in a conversation room after revocation is excluded by this filtering.

## Known caveats to inspect before relying on documentation

- `server/src/socket/events.ts` is present but empty in the supplied snapshot; event strings are currently defined inline in handlers and client hook.
- The server-rendered chat shell passes the validated `AUTH_BACKEND_URL` origin to the socket owner. Engine.IO connects directly to that origin at `/socket.io/`. The Next.js gateway handles HTTP API calls and ticket issuance.
- README structure/stack descriptions are not perfectly aligned with package manifests and actual source. Prefer code and manifests.
- Run the frontend API error regression suite from `client/` with `node test/api-error.test.mjs` on Node.js 22.15 or later. It uses the existing TypeScript compiler and the built-in Node test runner.
- Choose checks under the [risk-based testing policy](../AGENTS.md#risk-based-testing-policy). Neither package manifest declares a test script. When conversation authorization is affected, run `npm run build` in `server/` to compile the modules the fixture imports, then run `node test/conversationAuthorization.test.mjs`. The tests use Node's built-in test runner and replace MongoDB collection I/O and socket transport with fixtures.

### Phase 2D.1 connectivity

- The vanilla connectivity store records browser hints, gateway and Render HTTP evidence, socket state and connection epoch, and recovery status independently. Validated upstream API responses and the dedicated health route inform HTTP reachability. A successful health probe confirms the Express route answered and makes no database-readiness or authentication claim.
- `GET /api/gateway/health` uses the trusted Render API base, forwards no identity or cookies, and validates the existing database-free health response. Both hops disable caching. The upstream deadline is five seconds and the browser deadline is eight seconds.
- The current visible session owns one reconnect attempt and one timer. Socket.IO Manager retries are disabled. Retry starts around one second, uses ±25% jitter capped at 30 seconds, and honors longer applicable Retry-After deadlines. Ordinary healthy use generates no periodic probes. A durable eligibility check gates every new attempt.
- Connectivity is reset when private state is terminated. A healthy socket survives ordinary tab hiding. Returning to the same eligible session does not request a fresh ticket or reset the selected chat. Actual disconnects continue through the authorized recovery path.
- Socket connectivity and recovery are independent. Phase 2D.3 waits for acknowledged registration and room selection, then refreshes the conversation list, selected descriptor, history and block policy through current-session requests. Phase 2D.4 gates delivery on the selected conversation's synchronized state and displays retry and delivery-unknown status.

### Message history pagination

The browser selects cursor mode through the existing gateway. The server returns an exclusive boundary from the oldest row it actually returns. The message store owns a cursor and virtual origin per conversation and cancels obsolete reads on selection or generation changes. It merges older pages into current messages and records edits, unsends, receipts, and removals during the request. Local unresolved sends do not participate in cursor calculation.

The virtual origin moves only for newly prepended rows. Live tail updates preserve the anchor while the user reads older history. See [Message history API](MESSAGE_HISTORY_API.md) for the protocol and rollout.

Virtuoso estimates prepend compensation from measured item sizes. The first row can change height when its date separator moves to an older row, and margins outside measured rows cause accumulated offset error. Message spacing uses padding inside the measured row. Just before an older page commits, the chat records an unaffected visible canonical message and its viewport-relative position. After the virtualizer's geometry settles, the chat corrects its estimated position using the rendered row. The work is scoped to the selected conversation and private generation, bounded by animation frames, and cancelled on user scrolling input or disposal. Ordinary live arrivals do not change the virtual origin or start this correction.

### Message and summary reads

REST history batches reply population after trimming the pagination lookahead. REST writes and info project explicit message DTOs for the authenticated viewer. Conversation-list summaries use one additional projected message query per nonempty batch of canonical IDs, including a same-conversation check before decrypting the visible text. Existing-conversation lookup uses the same reader. Pagination, conversation ordering, unread counting and stored previews are unchanged. These query counts describe the implementation; production latency has not been measured.

### Client withdrawal observations

Reply and inline edit selections carry the canonical conversation and message IDs in the existing conversation store. The reply preview reads the current visible message, so selection carries no copied message content. Actual conversation transitions, including clearing the selection, discard both targets while the input draft remains owned by the mounted chat container. A confirmed withdrawal or confirmed private deletion invalidates matching composer references independently of the current selection. The inline edit draft is cleared when its target is invalidated, and delayed edit outcomes are fenced by the existing session and the particular edit selection.

Previously only the original message row changed on unsend. Nested previews, sidebar text and editing state could continue to render the old content. History requests now apply confirmed withdrawals to parent and quoted IDs before committing their page and cursor. Each request has a 512-entry observation limit and discards an overflowing result and performs one fresh authorized read. A second overflow leaves the page retryable. A separate in-memory map remembers up to 512 recent withdrawal IDs across live callbacks and clears on private session reset. After eviction, new socket arrivals require an authorized message-info read fenced by session, socket connection and eviction revision. Withdrawn rows reject late content updates. No browser storage is used.

Live sidebar previews retain their canonical message ID when available. A matching withdrawal suppresses the preview immediately. Server list entries can lack the preview ID; the client suppresses uncertain text, coalesces refresh requests within the same turn, and fences list responses by revision and authenticated session. A refresh error leaves the preview suppressed. The server remains authoritative for the replacement preview. Content already delivered before a withdrawal may have been observed or copied.

### Delete Chat reconciliation

Delete Chat still removes the selected sidebar entry optimistically and clears its selection. The previous rollback captured the full conversation array, so a withdrawal received while its row was absent could leave the backup eligible for restoration. The store now issues an authenticated conversation-list read after a rejected or ambiguous delete outcome. A unique operation owns the affected conversation, and session termination or a newer delete invalidates its result and cancels its read. Duplicate requests during the pending mutation are coalesced. Pending and reconciling deletions are excluded from overlapping list responses; successful deletes invalidate older list reads. No mutation is automatically retried.

Each reconciliation uses a scalar observation revision for withdrawals, confirmed private deletions and live updates to its target, even while the row is absent. Changes to list or participant authority also invalidate a crossing result. One replacement read is permitted, for at most two reads per failed delete; continued conflict or read failure leaves the row suppressed. Only the affected row from the existing authorized first page is reconciled, using surviving page neighbors for ordering and the server's unread count. Unrelated live rows and their order are retained. The existing participant privacy reconciliation applies to returned data. Full list reads overlapping a deletion or unresolved issue are invalidated if live summary or read-count changes would be lost. An explicit refresh remains available.

A definitive HTTP rejection and an ambiguous transport or server failure have different notices. A successful read reflects current list visibility, and absence from the first page does not establish the mutation outcome. If the read fails, the sidebar shows an unresolved notice and offers a read-only refresh. This adds one ordinary authorized list read after a failed mutation, or two if the first is invalidated, with existing server query and pagination costs. Session-local operation revisions and notices are cleared on session termination. No historical plaintext backup or global recovery loop is used. A later server-authorized refresh can restore a legitimately restored conversation. Live arrivals for a target during its pending mutation are resolved by subsequent authoritative reads, and a busy or unavailable backend can leave reconciliation unresolved until a fresh list read.

The Chromium history fixture still measures the same canonical anchor before and after the controlled prepend using the existing strict displacement below 8 px. Follow-on menu interactions now wait for stable, hit-tested geometry before dispatching real mouse input. Only the controlled first older-history response is delayed; subsequent older reads resolve normally. Returning to a conversation may render a retained reading position, so the fixture waits for the selected history request and uses real wheel input to reach the original message 100 before checking the composer and withdrawn text. This fixture adjustment leaves initial history positioning, the measured prepend, and every withdrawal and Message Info assertion in place.
