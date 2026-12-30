# ChatSpark Phase 1 performance audit

## Executive summary

ChatSpark provides authenticated messaging through a Next.js frontend, an Express and Socket.IO backend, and MongoDB. This audit assumes interactive direct chats, including accounts with long histories, multiple tabs and intermittent connectivity. Traffic volume, account-size distribution and hosting tier were unavailable.

The clearest measured opportunity is the chat route's JavaScript footprint. An existing local build references 938,554 gzip bytes, of which one chunk accounts for 669,781 bytes. The strongest source-backed latency candidates are the recovery workflow on ordinary conversation switches, MongoDB conversation-list fan-out and read-receipt work on message arrival. Their runtime contribution has yet to be measured. No Critical performance finding was established. The evidence supports focused changes in the current stack.

## Baseline and evidence

Source baseline `615779c`, with a clean starting worktree. Read the repository instructions, memory, [offline progress](OFFLINE_PROGRESS.md), and relevant architecture, schema, socket, pagination and deployment documentation. Source confirms the offline implementation exists. The configured-database index observations in offline progress and memory come from different checks. Current index inventory and query plans were outside this audit.

| Route | Unique manifest JS files | Raw bytes | Gzip bytes |
| --- | ---: | ---: | ---: |
| Homepage | 8 | 390,575 | 117,531 |
| Sign-in | 13 | 519,924 | 163,931 |
| Chat | 14 | 2,950,379 | 938,554 |

Used Node v22.23.2 to read `client/.next/app-build-manifest.json`, union each page entry with the root layout and, for sign-in, the auth layout, deduplicate `.js` paths, then sum file sizes and individual default `zlib.gzipSync` sizes. Chat's `913-0684ea4cc5675035.js` was 2,011,525 raw and 669,781 gzip bytes, about 71% of the chat total. These are artifact measurements. The artifact has no verified link to the audited commit. The calculation excludes CSS, fonts, RSC responses and on-demand imports and does not model browser cache, transfer encoding, prefetching, execution or hydration.

Source-derived baseline counts include four private REST reads per successful selected-conversation recovery pass, two without a selection, and up to one unread-count query per returned conversation. History is bounded to 50 messages per request plus one cursor lookahead. The outbox permits 50 total entries per partition and schedules a 500 ms wake after processing an entry, subject to earlier wakeups. None of these counts or intervals is an observed latency.

## Prioritized findings

Severity reflects likely user reach and cost under the stated workload. **Measured artifact** means actual local bytes were counted. **Source-confirmed work** means the code performs the operation under the stated trigger, with user-visible cost still unmeasured. **Hypothesis** identifies a bottleneck that depends materially on data or deployment conditions.

### High priority

#### PERF-01 · High · Rich message rendering ships on chat entry

- **Evidence and root cause.** Measured artifact. The large chat chunk contains language-grammar code. The chat window statically imports the message renderer, which imports full highlight.js, Prism syntax highlighting and Markdown/GFM. The chunk size measures the whole chunk, including any other bundled code. [Chat window](../client/features/chat/components/chat-window.tsx#L40) · [Message renderer, lines 5–10 and 239–256](../client/features/chat/components/message-content.tsx#L5)
- **User impact.** Chat can incur substantial script transfer and initialization before rendering any code message, especially on cold mobile loads. Browser impact remains unmeasured.
- **Optimization, complexity and risk.** Medium. Keep the plain-text path lightweight, load rich rendering on demand, and use a measured language subset for auto-detection with a plain-code fallback. Compare the production manifest and browser trace. Check Markdown links, code detection, highlighting, copy controls and row-height changes during scroll.

#### PERF-02 · High · Ordinary selection restarts full chat recovery

- **Evidence and root cause.** Source-confirmed work. A selection change cancels the current pass and restarts recovery. On a connected pass, registration and the room-selection acknowledgement precede parallel list, history and block-list reads. The descriptor follows that batch. Transport epoch changes also restart recovery and refresh profile independently. Fast A → B → A selection can initiate multiple passes even when superseded browser requests are cancelled. [Recovery, lines 48–92 and 100–187](../client/features/chat/services/chatRecovery.ts#L48) · [Socket, lines 180–209](../client/lib/socket.ts#L180)
- **User impact.** Opening or switching can wait through several dependent network phases. A slow list or block endpoint can delay readiness for the selected conversation.
- **Optimization, complexity and risk.** Medium to high. Measure phase timings, then test starting the descriptor alongside the authorized REST batch after room acknowledgement. Preserve denial precedence, per-request ownership and final policy agreement. Evaluate list/block refresh reuse on ordinary switches only after proving a current freshness boundary. Keep full reconnect reconciliation. Regression risks include stale membership, blocked sends becoming eligible, missed events and cross-conversation state publication.

#### PERF-03 · High · Conversation paging does work across the account before trimming

- **Evidence and root cause.** Source-confirmed work. The service loads all viewer memberships, sorts and skip/limits conversations, populates other members for all eligible membership IDs and counts unread per returned conversation. Canonical previews are batch-read after counts. The client requests 20 rows, while the controller parses page and limit without an explicit upper bound. A full default page issues 20 count operations even though they are scheduled concurrently. [Conversation service, lines 178–253](../server/src/services/conversation.service.ts#L178) · [Controller, lines 29–41](../server/src/controllers/conversation.controller.ts#L29) · [Client service, lines 3–6](../client/features/chat/services/conversation.service.ts#L3)
- **User impact.** Large accounts can see slower sidebar loads and reconnects. Concurrent requests can increase MongoDB pool pressure.
- **Optimization, complexity and risk.** Medium. Bound and validate paging with an approved API contract, select the page before populating its peers, and compare batching unread calculations against current count queries with representative execution plans. Start canonical preview lookup independently of unread counts once the page is known. Verify ordering, deleted-chat visibility, reciprocal presence and exact unread counts.

#### PERF-04 · High · Receipt bursts hydrate and resend potentially large ID sets

- **Evidence and root cause.** Source-confirmed work. Incoming active-chat messages trigger a REST read-marker write and socket receipt work. The socket queries all matching unread message documents without a narrow projection or batch size, checks sender preferences and emits IDs. The client iterates the receipt IDs with individual store updates, each mapping conversation rows. Backlog receipt cost can grow with both the receipt size and loaded history. [Client socket hook, lines 60–109](../client/features/chat/hooks/useChatSocket.ts#L60) · [Server receipt handler, lines 245–325](../server/src/socket/handlers.ts#L245) · [Message store, lines 350–370](../client/features/chat/store/useMessageStore.ts#L350)
- **User impact.** A burst or backlog can increase database traffic, packet size and client work while the user is reading or typing.
- **Optimization, complexity and risk.** Medium. Apply receipt IDs in one store update, project only IDs and sender fields, and measure before adding bounded coalescing or chunking. Keep unread markers and reciprocal receipts semantically distinct. Verify privacy opt-outs, monotonic statuses, other-device behavior and final receipt delivery after a burst.

### Medium priority

#### PERF-05 · Medium · Broad subscriptions invalidate unrelated chat views

- **Evidence and root cause.** Source-confirmed work. The screen and container subscribe to entire message and conversation stores, and the chat window subscribes to the entire conversation store. Screen message mapping depends on the whole per-conversation message dictionary. A background row update can therefore redo active message mapping, even with virtualized DOM rendering. [Screen, lines 69–111](../client/app/(protected)/chat/screen.tsx#L69) · [Container, lines 83–91](../client/features/chat/containers/ChatContainer.tsx#L83) · [Chat window, lines 141 and 281–296](../client/features/chat/components/chat-window.tsx#L141) · [Mapper](../client/features/chat/utils/messageMapper.ts#L3)
- **User impact.** Unrelated messages, typing and sidebar activity can use main-thread time while the active thread is being read or edited.
- **Optimization, complexity and risk.** Low to medium. Select exact state slices and the active message array with a stable empty fallback. Profile before adding wider memoization. Verify typing, editing, optimistic confirmation, privacy masking and scroll anchors.

#### PERF-06 · Medium · History and membership index coverage needs execution plans

- **Evidence and root cause.** Hypothesis. History combines conversation equality, viewer deletion exclusion and a compound cursor with descending timestamp and ID sort. The history compound index is documented for explicit provisioning. The membership schema declares no workload-specific indexes despite authorization and list reads by member or conversation. Actual indexes may be managed externally. [History query, lines 174–205](../server/src/services/message.service.ts#L174) · [Membership model, lines 12–35](../server/src/models/conversationMembers.model.ts#L12) · [Authorization service, lines 19–34](../server/src/services/conversationAuthorization.service.ts#L19) · [History provisioning](DATABASE_SCHEMA.md#message-history-index-provisioning)
- **User impact.** A blocking sort or high scan-to-return ratio would slow opening and older-page loading for long histories. Membership scans would also affect socket and REST readiness.
- **Optimization, complexity and risk.** Medium. Inventory actual indexes and run unhinted execution plans on realistic fixture data. Test the documented history index and membership indexes aligned to both lookup directions only where plans justify them. Check tied timestamps, visibility, index size and write amplification. A unique membership constraint would also require duplicate-data analysis and separate approval.

#### PERF-07 · Medium · Keyed send performs index metadata inspection on the write path

- **Evidence and root cause.** Source-confirmed work. The composer assigns a stable UUID. Keyed creation awaits `listIndexes`, checks the required unique index, then executes an idempotency lookup and, for a new send, a transaction. Socket delivery subsequently reloads the record, populates reply data, reads members and enumerates sockets before emitting. [Submission helper, lines 1–9](../client/features/chat/utils/messageSubmission.ts#L1) · [Message service, lines 47–61 and 132–165](../server/src/services/message.service.ts#L47) · [Socket handler, lines 189–208](../server/src/socket/handlers.ts#L189) · [Recipient selection, lines 22–45](../server/src/socket/conversationRecipients.ts#L22)
- **User impact.** Added database phases can increase canonical confirmation and receiver latency during rapid chat, particularly across regions.
- **Optimization, complexity and risk.** Medium to high. Time the index gate, transaction and fan-out independently. If metadata checks dominate, design a fail-closed validation lifecycle that detects missing or incompatible indexes after startup. Reuse read results only where current visibility is preserved. Keep majority transaction semantics, idempotency and recipient-specific projection. An invalid index assumption can compromise delivery integrity.

#### PERF-08 · Medium · Reconnect pays for fresh socket authentication and registration

- **Evidence and root cause.** Source-confirmed work. Each attempt obtains a new single-use ticket. Issuance inserts a record, redemption atomically removes it, socket middleware checks account existence around personal-room join, and registration fetches privacy settings. Retries may also probe health. Typing already debounces on the client and throttles starts on the server, but authorized start/stop events still read access and members. Client listeners have paired cleanup. [Client socket, lines 137–161](../client/lib/socket.ts#L137) · [Ticket service, lines 12–36](../server/src/services/socketTicket.service.ts#L12) · [Socket middleware, lines 8–26](../server/src/socket/index.ts#L8) · [Socket handlers, lines 42–77 and 386–407](../server/src/socket/handlers.ts#L42) · [Client listener lifecycle, lines 238–289](../client/features/chat/hooks/useChatSocket.ts#L238)
- **User impact.** Flapping networks and simultaneous tab reconnects can extend offline-to-ready time and increase database activity.
- **Optimization, complexity and risk.** Medium. Instrument ticket issuance, redemption, register acknowledgement, typing frequency and backoff before prioritizing changes. Coalesce repeated attempt triggers only if traces show collisions. Preserve single-use tickets, origin checks, the account-deletion race checks and typing privacy.

#### PERF-09 · Medium · Protected startup and sign-in serialize identity and data checks

- **Evidence and root cause.** Source-confirmed work. The root mounts the browser session lifecycle. Protected cold entry waits for local eligibility and a no-store identity request forwarded to Express. Password sign-in checks account credentials and then verifies the new transition before enabling private UI. Private REST middleware checks account existence per request. The identity route uses its own verifier and account read. On ordinary tab return, retained eligibility can restore visibility while an aged identity check runs in the background. [Root layout, lines 35–43](../client/app/layout.tsx#L35) · [Browser session, lines 147–198, 232–244 and 265–271](../client/lib/browser-session.ts#L147) · [Transition verification, lines 329–344](../client/lib/browser-session.ts#L329) · [Identity proxy, lines 12–28](../client/lib/server/application-identity.ts#L12) · [Auth service, lines 31–53](../server/src/services/auth.service.ts#L31) · [REST auth middleware, lines 5–14](../server/src/middlewares/auth.middleware.ts#L5) · [Identity route](../server/src/routes/user.route.ts#L33)
- **User impact.** Login and protected hard loads compound browser, gateway and database latency. Tab resume can generate a background identity request after 60 seconds.
- **Optimization, complexity and risk.** Medium. Time credentials, identity, RSC navigation and first usable chat independently. Remove duplicate verification only if observed for the same current transition and document. Preserve no-store responses, durable eligibility, issuance binding and existing-account checks. Regressions include stale session restoration after logout or replacement.

#### PERF-10 · Medium · Outbox drain repeats whole-partition reads with serial pacing

- **Evidence and root cause.** Source-confirmed work. A worker pass refreshes the partition, reads it again under the Web Lock, processes one entry and refreshes after releasing the lock. The read uses partition-index `getAll`, and each helper opens and closes the database. Delivery includes AES-GCM decrypt, strict IndexedDB status writes and an authenticated replay. Key provisioning is attempted independently of pending work so the offline composer can be available after disconnection. [Outbox, lines 50–86, 105–159 and 162–205](../client/features/chat/services/outbox.ts#L50) · [Storage, lines 116–135 and 184–191](../client/lib/offline-storage.ts#L116) · [Queue cap](../client/features/chat/services/outbox.ts#L225)
- **User impact.** Multi-message recovery can feel slow after chat reconnects. Empty-queue wakeups still touch storage. Crypto cost is unmeasured.
- **Optimization, complexity and risk.** Medium. Time IndexedDB opens, transactions, crypto and HTTP separately. Remove redundant reads where same-transition cross-tab observations remain correct. Test draining a small bounded batch serially under the existing lock only if pacing materially dominates. Preserve strict writes, expiry, session rechecks, stable IDs, key lifetime and retry/backoff.

#### PERF-11 · Medium · Virtualized history still retains and remaps loaded data

- **Evidence and root cause.** Source-confirmed retention. Rows and history state are stored by conversation. Prepend creates a new accumulated page array and invalidation marks histories for refresh. The workspace maps the entire selected array before Virtuoso displays its window. The composer also keeps drafts by conversation for the mounted lifetime. No heap growth or leak was measured. [Message store, lines 172–205 and 257–286](../client/features/chat/store/useMessageStore.ts#L172) · [Chat screen, lines 91–111](../client/app/(protected)/chat/screen.tsx#L91) · [Composer, lines 83–91](../client/features/chat/containers/ChatContainer.tsx#L83) · [Virtualized window](../client/features/chat/components/chat-window.tsx#L281)
- **User impact.** Repeated deep pagination and conversation switching can increase memory and mapping cost during long sessions.
- **Optimization, complexity and risk.** Medium. Measure retained heap after repeated pagination, switching and logout. If retention is material, bound inactive history first. Preserve unresolved optimistic rows, cursors, canonical scroll anchors, drafts and fresh authorization on reopening.

#### PERF-12 · Medium · Hosted startup and database readiness can diverge

- **Evidence and root cause.** Hypothesis. MongoDB opens asynchronously, Express listens independently, and the health handler is database-free. REST takes the browser → Next gateway → Express path, while sockets connect directly after ticket issuance. Hosting tiers, regions, idle policies and connection-start timing were unavailable. [Database startup, lines 8–31](../server/src/config/db.ts#L8) · [HTTP startup, lines 45–73](../server/src/index.ts#L45) · [Gateway, lines 74–107](../client/lib/server/api-gateway.ts#L74) · [Deployment configuration](OFFLINE_PRODUCTION_ROLLOUT.md#configuration)
- **User impact.** Following idle or deployment, a health response can precede successful authenticated reads, leading to slow or retried login and recovery.
- **Optimization, complexity and risk.** Low for measurement, medium for readiness changes. Compare warm and idle-window traces and separate gateway, Express startup and MongoDB-ready timing. Preserve cheap liveness. Add a separate readiness signal or change placement only if measurements justify the operational change. Check platform health routing and failure classification.

### Low priority

#### PERF-13 · Low · Code classification runs twice for rich message rows

- **Evidence and root cause.** Source-confirmed work. Chat rows call `detectRawCode` to classify layout and `MessageContent` calls it to decide rendering. Candidate code can invoke `highlightAuto` both times, despite row memoization and a memoized content component. [Chat row, lines 495 and 699–705](../client/features/chat/components/chat-window.tsx#L495) · [Detector and renderer, lines 20–66](../client/features/chat/components/message-content.tsx#L20)
- **User impact.** Code-heavy history could take longer to render after loading or receiving messages.
- **Optimization, complexity and risk.** Low. Compute classification once per content revision as part of PERF-01. Preserve withdrawn-row handling, language fallback and code-block sizing.

#### PERF-14 · Low · Explicit snapshot save authorizes and serializes sequentially

- **Evidence and root cause.** Source-confirmed work. Explicit snapshot save awaits bounded history, then the conversation list, then generates an ephemeral key, encrypts and writes the snapshot. Offline display reads and decrypts separately. Snapshot work is opt-in. [Snapshot service, lines 80–132 and 140–161](../client/features/chat/services/offlineSnapshot.ts#L80)
- **User impact.** Save confirmation may wait on two REST round trips and local storage. Runtime cost remains unmeasured.
- **Optimization, complexity and risk.** Low to medium. Measure first, then overlap the two authorized reads if final identity, snapshot revision, visibility and selection checks remain intact. Preserve ephemeral keys, expiration, withdrawal invalidation and fail-closed reload.

## User journey coverage

| Journey | Path checked and primary findings |
| --- | --- |
| Initial application load | Root lifecycle and public route assets, protected shell, chat route assets, identity and socket setup. PERF-01, PERF-08, PERF-09, PERF-12. |
| Signing in | Password verification and browser transition, OAuth handoff and fresh document eligibility. PERF-09, PERF-12. |
| Loading conversation list | Membership scope, page sort and offset, peer population, unread counts and canonical preview. PERF-03, PERF-06. |
| Opening a conversation | Acknowledged room selection, authoritative reads and virtualized rendering. PERF-02, PERF-05, PERF-06. |
| Switching conversations | Cancelled selection ownership, repeated recovery, retained rows and drafts. PERF-02, PERF-05, PERF-11. |
| Sending and receiving | Stable submission, transaction, viewer-specific socket fan-out, receipt path and rendering. PERF-04, PERF-05, PERF-07, PERF-13. |
| Loading older messages | Compound cursor, reply lookup, accumulated rows and anchor preservation. PERF-05, PERF-06, PERF-11, PERF-13. |
| Switching browser tabs | Durable eligibility and visibility mask, aged identity verification, reconnect and outbox wake triggers. PERF-08, PERF-09, PERF-10. |
| Recovering from disconnection | Health evidence, new tickets as needed, recovery barrier, snapshot invalidation and outbox replay. PERF-02, PERF-08, PERF-10, PERF-12, PERF-14. |

## Quick wins and implementation order

1. After approval, capture a clean production-mode baseline with installed tooling and synthetic accounts. Prioritize the measured chat chunk and instrument recovery and MongoDB timelines in parallel.
2. Reduce chat entry JavaScript and duplicate classification. Narrow Zustand subscriptions and batch client receipt updates. Check cold and warm entry, rendering, scroll and message transitions.
3. Reduce selection critical-path work and page-scope participant queries. Use measured query plans to decide on indexes and unread batching. Verify all authorization, freshness and receipt gates before deployment.
4. Use the profiling results to choose among keyed-send metadata, outbox drain, history retention and hosting changes. These require evidence of the corresponding cost and, for deployment or schema changes, explicit approval.

The highest-impact candidates are PERF-01 for cold browser entry, PERF-02 for repeated navigation, and PERF-03 and PERF-04 for database load under large accounts or message bursts.

## Measurement and verification strategy

- **Browser.** Use the existing Chromium chat/session fixtures and a production build. Capture cold and warm navigation separately with fixed CPU/network settings, including a slower mobile profile. Record JS transfer, parse/evaluation time, LCP on public entry, first usable chat, switch-to-history and switch-to-send-ready, React commits and long tasks. Compare plain-text and code-heavy histories. Test scroll anchors with the existing strict threshold and preserve selection and draft behavior.
- **REST and sockets.** Count requests and events per journey and correlate browser timings with gateway, Express and MongoDB timings via opaque request identifiers in an approved environment. Measure status-only ticket and key calls, time to canonical confirmation and peer receipt, reconnect and replay duration, and client event counts during a burst. Exercise a warm tab switch, an aged tab return and a disconnect during selection. Collect no message content, token, key or credential bodies.
- **Database.** In a disposable environment, compare small and large membership sets, deep histories with tied timestamps and per-viewer deletions, and active unread backlogs. Record winning stages, documents and keys examined, rows returned, command counts, pool wait, transaction latency and index size. Compare before/after on identical datasets and keep production index rollout separate.
- **Offline and heap.** Time IndexedDB opens, strict transactions, encryption/decryption and queue drain for empty, one-item and near-cap partitions over two tabs. Collect heap after repeated open, paginate, switch and logout cycles. Reuse fixtures for logout, replacement, withdrawal, stale-response rejection, delivery deduplication, anchor stability and ciphertext cleanup.
- **Hosted.** After environment access and approval, measure warm versus post-idle preview runs and use server timing or logs to separate platform wake, database readiness and network hops. Report sample count, device/runtime, fixture size, cache state, median and tail latency with raw variation. Set improvement targets after the baseline. Use focused regressions during implementation and broader gates for cross-system milestones.

## Blockers and limitations

This was a source and build-artifact audit. Live browser timings, React profiles, heap snapshots, authenticated API latencies, database execution plans and hosted cold starts remain unmeasured. Existing fixture results in memory are functional evidence, including historical scroll-anchor measurements. The audit made no hosted calls, used no production accounts or data, and made no claims about current hosting configuration or index inventory. Public-profile, settings and avatar performance were outside the selected journeys. No dependencies were installed, no application code or configuration changed, and application suites and production builds were deferred for this documentation-only change.

**Verdict.** Establish the reproducible browser baseline, then reduce the chat entry bundle and profile selection recovery before authorizing changes to database or deployment behavior.
