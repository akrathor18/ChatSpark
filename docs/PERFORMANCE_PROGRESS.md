# ChatSpark Phase 2A performance progress

Phase 2A addresses PERF-01 and PERF-13. Baseline revision `90b7c78948cc7302554e1bed1eb6a7845cb4e194` had only the untracked Phase 1 audit in its worktree.

## Changes

- `client/features/chat/components/chat-window.tsx` and `message-content.tsx` share one code classification per visible row and content revision. Ordinary text and HTTP links render directly. Late detector results are scoped to the current content and discarded after cleanup.
- `message-markdown.tsx` defers the existing Markdown/GFM renderer and URL sanitization. `message-code-block.tsx` preserves copy controls and renders plain code while highlighting loads. `message-highlighting.tsx` uses one selective Highlight.js engine for auto-detection and fenced syntax highlighting. Unsupported fences retain the language label, text and copy support. Unrecognized unfenced code remains readable as ordinary text.
- `client/test/browser-session.integration.mjs` adds a production bundle measurement mode with rich rendering assertions and delayed-module checks. `docs/ARCHITECTURE.md`, `CHANGELOG.md` and `MEMORY.md` record the implementation.

## Production build measurements

Next.js 15.5.18 on Node v22.23.2. Measured the unique JavaScript files in each production page and applicable layout manifest entries with file sizes and default per-file Node gzip. These totals exclude CSS, fonts, RSC and deferred scripts.

| Route | Raw bytes before → after | Raw change | Gzip bytes before → after | Gzip change |
| --- | ---: | ---: | ---: | ---: |
| Homepage | 390,575 → 391,982 | +1,407 (+0.36%) | 117,531 → 118,103 | +572 (+0.49%) |
| Sign-in | 519,924 → 521,347 | +1,423 (+0.27%) | 163,931 → 164,515 | +584 (+0.36%) |
| Chat | 2,950,379 → 1,224,534 | −1,725,845 (−58.50%) | 938,554 → 362,248 | −576,306 (−61.40%) |

The baseline chat manifest contained a 2,011,525-byte chunk (669,781 gzip) with language grammars. The original message renderer statically imported full Highlight.js, Prism through React Syntax Highlighter, React Markdown and remark-gfm. The chunk total includes all its code. Individual baseline dependency sizes were not attributed. The optimized route's static chunks contain no Highlight.js registration or Markdown tokenizer markers and the loadable manifest identifies separate rich renderer assets. Shared Webpack runtime growth accounts for most of the small public-route increases.

| Deferred import | JS files | Raw JS bytes | Gzip JS bytes |
| --- | ---: | ---: | ---: |
| Markdown and GFM | 2 | 146,336 | 43,896 |
| Highlight.js engine, grammars and renderer | 2 | 107,973 | 36,076 |
| Total when both load | 4 | 254,309 | 79,972 |

Highlighting also adds 856 raw bytes of deferred CSS (401 gzip). No dependency or lockfile changed. React Syntax Highlighter remains installed and has no application import path.

## Focused browser measurements and verification

The existing loopback Chromium fixture ran against each production build with the HTTP cache disabled, one navigation per scenario. Both used 50 history rows. The rich scenario put Markdown, an unsupported fence, unfenced JavaScript and fenced TypeScript together in the initial visible history. Browser requests include an extra Next.js route chunk outside the manifest calculation.

From `client/`, set `CHROME_PATH` and `CHATSPARK_BUNDLE_BROWSER=1` and run `node --test-name-pattern="Chromium keeps" test/browser-session.integration.mjs` against a production build.

| Browser JS through scenario readiness | Before | After | Change |
| --- | ---: | ---: | ---: |
| Plain script requests | 15 | 15 | 0 |
| Plain decoded bytes | 2,959,006 | 1,233,168 | −1,725,838 (−58.3%) |
| Plain encoded body bytes | 941,580 | 365,281 | −576,299 (−61.2%) |
| Plain transfer bytes | 946,080 | 369,781 | −576,299 (−60.9%) |
| Code script requests | 15 | 19 | +4 (+26.7%) |
| Code decoded bytes | 2,959,006 | 1,487,477 | −1,471,529 (−49.7%) |
| Code encoded body bytes | 941,580 | 445,253 | −496,327 (−52.7%) |
| Code transfer bytes | 946,080 | 450,953 | −495,127 (−52.3%) |

Plain history requested no rich JS. The code scenario requested the four deferred assets after selection. Transfer bytes include Chromium's reported overhead.

| Browser observation, ms | Before | After | Observed change |
| --- | ---: | ---: | ---: |
| Plain navigation → first visible history and composer | 21,070 | 4,621 | −16,449 (−78.1%) |
| Code navigation → first visible history and composer | 10,587 | 3,494 | −7,093 (−67.0%) |
| Plain selection → visible history and composer | 3,738 | 866 | −2,872 (−76.8%) |
| Code selection → rendered rich content and assertions | 3,033 | 1,669 | −1,364 (−45.0%) |
| Plain cumulative Chromium ScriptDuration | 9,121 | 1,505 | −7,616 (−83.5%) |
| Code cumulative Chromium ScriptDuration | 3,949 | 1,130 | −2,819 (−71.4%) |

Navigation-to-composer combines sidebar readiness and selection-to-composer. The code assertion includes asynchronous renderer completion and fixture polling. ScriptDuration includes all script execution to the sample point. Dedicated parse/evaluation timing was not collected. Timings are single-run observations on a variable-load Windows host. They include fixture and local server delays and are unsuitable as production latency claims.

Baseline and optimized production builds passed. The optimized Chromium measurement passed both the rendering assertions and the delayed-module regression. It held rich requests during a message withdrawal and a session denial and verified that the withdrawn or concealed content stayed hidden.

Standalone TypeScript, focused ESLint, fixture syntax check and the built protected-shell check passed. The targeted history run passed withdrawal, optimistic confirmation, composer and offline snapshot assertions. The preserved row moved 0.25 px against the existing strict 8 px limit. The six-width UI fixture passed on its final isolated run, including code copy, wide-code scrolling and mobile Reply. Two earlier runs timed out at the mobile long-press Reply hit test. The diagnostic retry preserved the existing assertions and time limits. Complete client and server test suites were deferred.

## Limitations

The selected grammars cover common languages. A language outside that set may render without coloring or fall back to plain text during automatic detection. Asynchronous format changes can remeasure visible rows. The existing virtualizer and scroll-anchor logic remain in use. Production hosting, physical devices and real-account testing are outside this phase.

Suggested commit message

`perf(chat): defer rich message rendering and reuse code classification`

## Phase 2B — Zustand subscriptions

PERF-05. Started at revision `90b7c78` with the accepted Phase 2A changes in the worktree. Whole-store subscriptions notified the screen, container and window on unrelated changes. Mapping depended on the identity of the complete message dictionary. Stable container props were also needed because actual sidebar changes still render the screen.

- `client/app/(protected)/chat/screen.tsx` selects the sidebar fields it uses and the active message array. Memoized chat props depend on the selected participant, selection, snapshot status and relevant readiness fields.
- `client/features/chat/containers/ChatContainer.tsx` selects active pagination, reply and typing state and passes the selected ID and typing flag to `client/features/chat/components/chat-window.tsx`. The window retains the row-level edit selector.
- `client/features/chat/hooks/useChatSocket.ts` stabilizes send and typing callbacks while retaining the existing session, selection and delivery checks. `client/features/chat/utils/messageMapper.ts` maps one conversation payload and preserves legacy envelope handling.
- `client/test/browser-session.integration.mjs` reuses the socket and history fixtures for activity counts, unread ordering, active and inactive typing, presence and draft restoration. The architecture notes, changelog and memory record the change.

### Activity and interaction measurements

Identical loopback Chromium fixtures used two conversations and 50 initial rows in the selected conversation. Temporary passive-effect counters recorded commits for the screen, container and window. A function-entry counter recorded mapping executions. Each sample counted through the same 250 ms settling window. Timings measure dispatch through the first successful DOM check, including fixture polling and loopback work. One sample per interaction is insufficient to establish a latency improvement.

| Interaction | Screen commits before → after | Container commits before → after | Window commits before → after | Mapping calls before → after | Observed ms before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Inactive arrival | 1 → 1 | 1 → 0 | 1 → 0 | 1 → 0 | 103 → 107 |
| Active arrival | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 82 → 92 |
| Inactive typing | 1 → 0 | 1 → 0 | 1 → 0 | 0 → 0 | No visible response |
| Active typing | 1 → 0 | 1 → 1 | 1 → 1 | 0 → 0 | 24 → 30 |
| Sidebar presence | 1 → 1 | 1 → 0 | 1 → 0 | 0 → 0 | 97 → 97 |
| Composer input | 0 → 0 | 1 → 1 | 1 → 1 | 0 → 0 | 25 → 40 |
| Conversation switch | 7 → 6 | 7 → 6 | 7 → 6 | 2 → 2 | 194 → 202 |

The active history mapper ran once less on an inactive arrival. Conversation switch required the same two mapping calls and one fewer commit at each measured boundary. The sample timings showed no consistent speedup. History anchor displacement was 0.75 px before and 0.25 px after, both below the existing strict 8 px limit.

### Focused verification and limits

Both instrumented builds completed, and each Chromium comparison passed 5/5 checks. The fixtures exercised active and inactive arrivals, unread ordering, typing, presence, draft restoration, optimistic confirmation, inline edit invalidation, replies, history pagination, outbox queue and confirmation statuses, withdrawal and the private session gate. Five targeted Node regressions passed for withdrawal, composer invalidation, stale session data and sidebar reconciliation. The clean production build, standalone TypeScript, focused ESLint, fixture syntax check, built protected-shell checks (2/2) and `git diff --check` passed. Temporary counters were removed from application source.

Active-chat changes still render their dependent components. Sidebar rendering, receipt processing and recovery scheduling retain their existing behavior. Production latency and full test suites were outside this phase.

The clean Phase 2B chat manifest measured 1,226,292 raw and 362,721 gzip JavaScript bytes, 473 gzip bytes above Phase 2A. The loadable manifest still lists Markdown and highlighting as deferred modules. The initial chat chunks contain neither the profiling counter nor highlighting registration and Markdown tokenizer markers.

Suggested commit message

`perf(chat): scope Zustand subscriptions to active chat state`

## Phase 2C — Read receipts

PERF-04. Baseline revision `bfd5c21e2ffa92450bdcf4c1c89d6cf91a0cd061` had a clean worktree. Each receipt ID previously traversed the conversation's loaded messages and notified subscribers separately. The socket handler retrieved and hydrated the matching message documents and fetched a broader privacy projection for uncached users.

- `client/features/chat/hooks/useChatSocket.ts` dispatches one batch after its session check. `client/features/chat/store/useMessageStore.ts` deduplicates IDs, records receipts for crossing history reads and scans loaded rows once. It preserves unaffected references and skips publication if every matching row is already read or absent.
- `server/src/socket/handlers.ts` uses lean receipt queries with `_id` and `senderId`, and requests only `privacySettings.readReceipts` for uncached users. Membership, the reciprocity predicate, ID-only payloads and routing retain their existing behavior. The sender's personal room covers that account's devices, while the reader receives the echo on the requesting socket. The sidebar unread count still follows the separate REST read-marker path.
- `client/test/api-error.test.mjs`, `client/test/browser-session.integration.mjs` and `server/test/conversationAuthorization.test.mjs` add focused measurement and regression coverage. `docs/SOCKET_EVENTS.md`, `CHANGELOG.md` and `MEMORY.md` record the behavior and results.

### Before and after

The Node client workload applied each batch to 101 loaded rows with another conversation present. Durations are medians of 25 samples per size with fresh unread fixture rows. The baseline uses the original loop over `updateMessage`; the optimized fixture calls the same batch operation as the socket listener.

| Receipt IDs | Message store updates | Message-array traversals | Median store processing, ms |
| ---: | ---: | ---: | ---: |
| 1 | 1 → 1 | 1 → 1 | 0.345 → 0.468 |
| 10 | 10 → 1 | 10 → 1 | 1.545 → 0.588 |
| 50 | 50 → 1 | 50 → 1 | 8.345 → 0.725 |
| 100 | 100 → 1 | 100 → 1 | 20.772 → 0.938 |

Conversation-store updates and conversation-array traversals were zero in both versions. The batch reduced measured store processing at 10, 50 and 100 IDs. The single-ID sample showed no improvement. Reordered duplicates and absent IDs left store references unchanged.

The server workload ran the actual socket handler and Mongoose query construction with mocked MongoDB collection I/O. Each uncached single-sender batch issued seven operations in both versions: membership lookup, conversation lookup, two preferences lookups, member list, message query and status update. The baseline message query excluded only `submissionFingerprint`; the optimized query explicitly includes two fields, `_id` and `senderId`. The uncached preference projection narrowed from `privacySettings` to `privacySettings.readReceipts` with MongoDB's default `_id`. These are the observed query options, not measured database wire bytes.

| Receipt IDs | MongoDB collection calls | JSON bytes per receipt payload | Mocked handler duration, ms |
| ---: | ---: | ---: | ---: |
| 1 | 7 → 7 | 125 → 125 | 144.05 → 26.89 |
| 10 | 7 → 7 | 368 → 368 | 44.48 → 17.07 |
| 50 | 7 → 7 | 1,448 → 1,448 | 168.86 → 51.60 |
| 100 | 7 → 7 | 2,798 → 2,798 | 211.87 → 45.97 |

Payload sizes exclude Socket.IO framing. Each test sent the same JSON to the sender room and reader socket. Single mocked-handler samples include query construction and fixture overhead under variable host load. They do not establish MongoDB or hosted latency improvements.

The Chromium fixture loaded two history pages, then sent each batch and repeated it after the first commit settled. The fixture-only DevTools hook counted React root commits during a 250 ms settling window. Browser times include loopback delivery, DOM work and test polling.

| Receipt IDs | First notification commits | Duplicate notification commits | First visible receipt, ms |
| ---: | ---: | ---: | ---: |
| 1 | 3 → 3 | 2 → 0 | 104 → 54 |
| 10 | 3 → 3 | 2 → 0 | 58 → 49 |
| 50 | 3 → 3 | 2 → 0 | 100 → 91 |
| 100 | 3 → 3 | 2 → 0 | 93 → 124 |

Each browser run passed all four sizes. First-notification commit counts were already batched by React. Duplicate notifications stopped producing commits. The single-run browser timings varied by scenario and do not establish an interaction speedup.

To repeat the receipt browser fixture from `client/`, set `CHROME_PATH` and `CHATSPARK_RECEIPT_BROWSER=1`, then run `node --test-name-pattern="Chromium keeps" test/browser-session.integration.mjs` against the production build.

### Focused verification and limits

Client and server production builds, standalone client TypeScript, focused client ESLint, fixture syntax and `git diff --check` passed. The focused client and server Node runs passed 8/8 checks each. The server run reported existing warnings for Mongoose's deprecated `new` option in other query paths. Chromium passed 5/5 receipt checks on each build and 13/13 optimized chat, history, offline and cross-tab checks. The history anchor moved 0.25 px within the existing strict 8 px limit. The built protected-shell checks passed 2/2.

The fixtures exercised reciprocal opt-outs, membership, the existing block and deletion behavior, sender-room delivery and reader echo, duplicate and reordered IDs, active history races, session replacement and logout, unread counts, and offline recovery. Full suites, live MongoDB and hosted performance were deferred. The results support batching each delivered client event and narrowing its server query. Any future inter-event coalescing or chunking needs separate evidence from repeated notifications and higher-volume workloads.

Suggested commit message

`perf(chat): batch read receipts and narrow receipt queries`

## Phase 3A — Conversation switching

**Investigation accepted, implementation deferred.** The audit at clean revision `2d3d10fc0f0b00487beafd0e963c0f30f6ac5572` retained the current production sequence. Starting the full descriptor alongside the other reads would move its authorization and participant observations earlier. Request ownership and cancellation protect against old selections. They cannot identify an earlier successful descriptor whose authorization changed during the same selection.

### Dependency sequence and blocker

1. Recovery awaits the socket registration promise for the current connection epoch and requests the active-room acknowledgement. A rejected room selection can clear the target before any recovery GET. Registration is already shared per epoch by `client/lib/socket.ts`, including the promise awaited when changing rooms.
2. The list, selected history and block list run concurrently. The stores guard their own results. The selection's independent REST read-marker write can overlap this work.
3. After the batch, the descriptor rechecks membership and send policy, and its participant projection is applied. Readiness still requires the current request owner, matching room and descriptor send policy, and no invalidation during the pass.

The targeted denial regression lets authorized history resolve while the list is held. Membership then changes, and the trailing descriptor returns 404. The selected conversation is cleared, loaded history is discarded, and sending stays unavailable. In the same fixture an earlier descriptor would have returned success. The sidebar page omits that target even while authorized, so its absence cannot substitute for the trailing check. An earlier participant projection can also reintroduce presence fields that the concurrent list cleared. Merging success results at the end or giving observed 404s priority does not recover a denial that was never queried.

The available overlap therefore does not preserve the existing observation boundary. A separate design could explore an authoritative final check with a smaller response or server-issued freshness information covering membership, block policy and participant privacy. Any refresh reuse or protocol change needs approval. No caching, request removal or production source changes were made.

### Repeated baseline measurements

The existing production bundle ran against the loopback Chromium and Socket.IO fixture. Seven fresh documents each opened A, opened B for the first time, and returned to A. Timings are median and observed range, in milliseconds. A has 50 initial history rows and B has one. The first open also includes first-use UI work. History visibility is the first DOM observation of the target row. The send-ready proxy requires that row and the removal of the paused-send notice. Socket durations measure fixture handling through acknowledgement, while REST durations measure fixture ingress through response completion. These surfaces do not isolate network RTTs or production backend processing.

| Switch | Samples | History visible, median (range) | Send-ready proxy, median (range) |
| --- | ---: | ---: | ---: |
| First open of A | 7 | 677 (606–856) | 677 (606–856) |
| First open of B | 7 | 233 (196–366) | 330 (302–452) |
| Return to A | 7 | 395 (363–444) | 412 (363–457) |

| Operation | Samples | Duration, median (range) |
| --- | ---: | ---: |
| Initial socket registration | 7 | 30 (25–38) |
| Room selection acknowledgement | 21 | 31 (24–39) |
| Conversation list | 21 | 110 (102–150) |
| Message history | 21 | 87 (82–104) |
| Block list | 21 | 66 (57–83) |
| Conversation descriptor | 21 | 82 (71–123) |
| REST read marker | 21 | 5 (1–18) |

Each timed switch recorded one room-selection event, zero new registration events, four recovery GETs and one read-marker PATCH for the fixture's known target. After each batch the descriptor started in a separate stage. The fixture used the same configured delays for all runs. Differences between the two first-open targets and the revisit include content and browser work. The sample supports ranges, with no stable tail percentile. There is no optimized dataset or measured latency improvement because the production dependency depth and operation counts were retained.

Reproduce from `client/` with `CHROME_PATH` and `CHATSPARK_SWITCH_BROWSER=1` set, then run `node --test-name-pattern="Chromium keeps" test/browser-session.integration.mjs` against the production build.

### Changed files and verification

- `client/test/browser-session.integration.mjs` adds opt-in repeated timing and request tracing.
- `client/test/api-error.test.mjs` covers the late descriptor denial and a block arriving during selection.
- `docs/PERFORMANCE_PROGRESS.md` and `MEMORY.md` record the safety finding and measurements.

The timing fixture passed all 21 switches. Focused Node checks passed 13/13, including rapid A → B → A with late acknowledgements, late descriptor denial, block changes, and recovery ownership. Chromium history and cross-tab regressions passed 12/12, including live arrivals during history loading, withdrawal, draft preservation, logout, account replacement, reconnect and offline outbox replay. The history anchor moved 0.75 px against the strict 8 px limit. Standalone TypeScript, focused ESLint, fixture syntax and `git diff --check` passed. The timing fixture used the existing clean production build. Full suites, hosted measurements and a fresh production build were deferred for this fixture-only change.

Suggested commit message

`test(chat): measure conversation switches and cover authorization races`

## Phase 3B — Conversation list

PERF-03. The service selects the same viewer membership window, applies the existing viewer deletion filter and sort, and then loads peer memberships and participant profiles for the returned page. A page with no rows returns before participant and viewer-presence lookups. The conversation projection retains type and canonical preview pointers. The peer membership projection keeps conversation and user IDs. The participant projection still provides every response field, including email and the privacy preference needed to gate last-seen data. The client still requests page 1 with a limit of 20.

- `server/src/services/conversation.service.ts` implements page-scoped participant reads. The Phase 3A trailing descriptor authorization check stays in place.
- `server/test/conversationAuthorization.test.mjs` adds a controller workload, paging and read-marker regressions, and a withdrawal crossing a pending count.
- `CHANGELOG.md`, `MEMORY.md` and this report record the change and its measurements.

### Synthetic controller measurements

The fixture invoked the real controller and Mongoose queries with collection I/O mocked. It used unique peers and one unread message per conversation, one warm-up, and nine timed invocations at each size. Documents are rows returned by collection mocks, excluding count results. Bytes are the controller's serialized JSON response. Time is median with minimum–maximum in parentheses, in milliseconds.

| Account conversations | Collection operations | Unread queries | Documents returned | Peer memberships / profiles, each | JSON bytes | Mocked controller ms before → after |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 16 → 16 | 10 → 10 | 51 → 51 | 10 → 10 | 3,130 → 3,130 | 16.9 (10.9–29.0) → 21.0 (16.7–33.8) |
| 50 | 26 → 26 | 20 → 20 | 191 → 131 | 50 → 20 | 6,200 → 6,200 | 34.7 (31.3–44.7) → 35.6 (26.9–51.1) |
| 100 | 26 → 26 | 20 → 20 | 341 → 181 | 100 → 20 | 6,200 → 6,200 | 72.9 (68.7–96.1) → 58.1 (48.1–76.4) |
| 500 | 26 → 26 | 20 → 20 | 1,541 → 581 | 500 → 20 | 6,200 → 6,200 | 1,121.6 (1,043.7–1,342.0) → 339.1 (322.0–411.3) |

The 500-conversation fixture returned 960 fewer documents (62.3%) and populated 96% fewer peers. Viewer memberships still scale with total conversations. The new page dependency adds a serial step before peer population. The mocked duration includes JavaScript filtering and Mongoose population overhead and measures the controller with collection I/O replaced.

### Disposable MongoDB measurements

Compared the baseline and optimized services on a local MongoDB 8.0 process bound to loopback with a fresh temporary database. The fixture used 12 messages per conversation, one warm-up per version, then nine invocations in alternating order. Each comparison asserted byte-for-byte equality of the serialized service result. Times include MongoDB, Mongoose and JSON serialization and exclude HTTP. The temporary database used default `_id` indexes only. No application indexes were provisioned.

| Account conversations | Baseline service ms, median (range) | Optimized service ms, median (range) |
| ---: | ---: | ---: |
| 10 | 54.5 (43.0–80.7) | 51.3 (44.6–65.6) |
| 50 | 71.9 (56.9–104.5) | 78.7 (59.6–157.5) |
| 100 | 74.2 (67.9–88.5) | 67.0 (62.1–96.5) |
| 500 | 160.5 (153.8–207.8) | 135.4 (122.3–179.1) |

At 500 conversations, the peer-membership execution plan returned 500 → 20 documents while examining 1,000 in both versions and zero index keys. The baseline root stage was `COLLSCAN`; the optimized root was `PROJECTION_SIMPLE` above the scan. A representative find using the unread-count predicate returned six rows and examined 6,000 documents and zero keys. This is a predicate plan, not the internal count plan. These plans show reduced returned work in the unindexed fixture. Deployed index coverage and conversation-switching latency were not measured.

### Deferred query and contract changes

Each unread count uses its conversation's own `lastReadAt` cutoff and excludes the viewer's outgoing messages. The existing count does not filter withdrawn or deleted message rows. A candidate batch could use one cutoff predicate per conversation plus grouping, but command count alone does not establish a benefit over the existing conversation-index lookups across histories and visibility patterns. Exact counts and read-marker semantics remain as implemented.

Canonical previews are fetched after unread counts settle. The new regression holds a count while the last message is withdrawn. The trailing preview query omits it. An earlier preview query could return the old message and publish it after the withdrawal. Moving that query earlier requires an independent freshness check.

The controller still parses page and limit as before. Separately propose positive integers and a maximum limit of 100, subject to API consumer review and approval. This would change handling of requests outside those bounds.

### Focused verification

The server TypeScript build and 8/8 focused server checks passed. The checks covered empty and out-of-range pages, large accounts, visible page order, read-marker updates, deleted conversations, preview withdrawal, membership removal, block policy and bilateral presence. The server test run reported existing Mongoose warnings about the deprecated `new` option. Client recovery and list reconciliation checks passed 20/20, including live updates crossing list reads, session replacement, logout and reconnect. Production data, full suites and browser timing were outside this phase.

Suggested commit message

`perf(chat): scope conversation participant queries to the requested page`

## Phase 3C — MongoDB index optimization

PERF-06. Index recommendations only. No application queries, model declarations, provisioning scripts or production indexes changed. Phase 3B is accepted. Unread batching and preview parallelization remain deferred.

### Inventory

Read-only `listIndexes` on the configured `chatspark` database confirmed the inventory below. No application bootstrap was used. This is the configured target's current metadata. Any other deployment needs its own preflight.

| Collection | Schema-declared and MongoDB defaults | Actually provisioned on the configured target |
| --- | --- | --- |
| `messages` | Implicit `_id_`, `conversationId_1`, partial unique `unique_message_sender_client_id` on `{ senderId: 1, clientMessageId: 1 }` for string client IDs. Idempotency disables schema auto-creation and gates keyed sends. | All three present. The documented explicit history compound is absent. |
| `conversationmembers` | Implicit `_id_` only. No uniqueness constraint on membership pairs. | `_id_` only. Both lookup directions lack an index. |
| `conversations` | Implicit `_id_` only. | `_id_` only. It supplies the sidebar ID window, followed by a sort. |
| `outboxsessions` | Implicit `_id_` and `expiresAt_1` TTL (0 seconds). | Both present. The offline runbook provisions the TTL explicitly. |
| `users`, `sockettickets` | User unique email, sparse unique username and normalized username, partial unique provider binding. Socket ticket unique hash and expiry TTL. Both collections have implicit `_id_`. | All listed indexes present, including the 0-second ticket TTL. |

The production runbook explicitly manages keyed-send idempotency and outbox expiry. The history recipe in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#message-history-index-provisioning) builds the existing recommendation only on a disposable target. The checked-in offline rollout script is a disposable verification fixture. The application connection does not override Mongoose's automatic indexing defaults, so adding ordinary schema index declarations would change provisioning behavior.

### Fixture and measurements

Windows MongoDB 8.0.12, disposable standalone server bound to loopback, fresh temporary data directory, same baseline indexes for the three measured collections as the configured database. The fixture seeded 60,080 messages (two 30,000-row histories and one 80-row history), 40,000 memberships and 20,000 conversations. One viewer belongs to 500 conversations. Messages tie in groups of up to 40 per timestamp and every fifth row is deleted for that viewer. A second member sees those rows. The list excludes every eleventh conversation for the viewer and sorts by distinct, shuffled `updatedAt` values. Peer reads use an explicit 20-conversation window.

Queries mirror the service filters, projections, sort and limits. History requests fetch 21 rows for a page size of 20. The deep cursor starts inside a tie with about 6,000 older rows and uses the two-branch timestamp/ID boundary. Membership authorization uses both equality predicates and a one-row limit. Recipient lookup uses conversation equality. Sidebar membership uses viewer equality, then the conversation query applies the 500 IDs, viewer exclusion, sort and offset. MongoDB and driver times are medians across nine unhinted `explain("executionStats")` calls and nine paired cursor materializations per case. Driver ranges show min–max. Documents, keys and returned rows come from the matching execution plan. Zero results have no scan-to-return ratio. Blocking `SORT` and streaming `SORT_MERGE` are distinct.

| Query | Index configuration | Winning stages (root first) | Docs / keys / returned | Docs per returned | MongoDB ms | Driver ms (range) |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Large first page | Baseline | `SORT → FETCH → IXSCAN(conversationId_1)` | 30000 / 30000 / 21 | 1428.57 | 455 | 470.531 (340.294–832.770) |
| Deep cursor with timestamp tie | Baseline | `SORT → FETCH → IXSCAN(conversationId_1)` | 30000 / 30000 / 21 | 1428.57 | 366 | 355.589 (286.790–618.512) |
| Small first page | Baseline | `SORT → FETCH → IXSCAN(conversationId_1)` | 80 / 80 / 21 | 3.81 | 3 | 7.534 (5.452–15.175) |
| Large first page, second viewer | Baseline | `SORT → FETCH → IXSCAN(conversationId_1)` | 30000 / 30000 / 21 | 1428.57 | 507 | 551.718 (456.860–1026.791) |
| Membership hit | Baseline | `LIMIT → PROJECTION_SIMPLE → COLLSCAN` | 997 / 0 / 1 | 997.00 | 3 | 4.777 (4.366–7.153) |
| Membership miss | Baseline | `LIMIT → PROJECTION_SIMPLE → COLLSCAN` | 40000 / 0 / 0 | — | 90 | 84.009 (68.689–132.614) |
| Viewer membership list | Baseline | `PROJECTION_SIMPLE → COLLSCAN` | 40000 / 0 / 500 | 80.00 | 105 | 92.914 (78.184–237.859) |
| Conversation recipients | Baseline | `PROJECTION_SIMPLE → COLLSCAN` | 40000 / 0 / 2 | 20000.00 | 88 | 88.796 (72.706–144.431) |
| Sidebar peers | Baseline | `PROJECTION_SIMPLE → COLLSCAN` | 40000 / 0 / 20 | 2000.00 | 231 | 163.573 (71.476–463.122) |
| Sidebar page 1 | Baseline | `PROJECTION_SIMPLE → SORT → FETCH → IXSCAN(_id_)` | 500 / 501 / 20 | 25.00 | 16 | 33.664 (13.393–66.416) |
| Sidebar offset 400 | Baseline | `PROJECTION_SIMPLE → SKIP → SORT → FETCH → IXSCAN(_id_)` | 500 / 501 / 20 | 25.00 | 24 | 30.763 (14.403–50.391) |
| Large first page | History compound | `LIMIT → FETCH → IXSCAN(conversation_createdAt_id_desc)` | 26 / 26 / 21 | 1.24 | 3 | 8.331 (5.072–82.644) |
| Deep cursor with timestamp tie | History compound | `LIMIT → FETCH → SORT_MERGE → IXSCAN(conversation_createdAt_id_desc) → IXSCAN(conversation_createdAt_id_desc)` | 26 / 26 / 21 | 1.24 | 8 | 10.090 (6.495–49.749) |
| Small first page | History compound | `LIMIT → FETCH → IXSCAN(conversation_createdAt_id_desc)` | 26 / 26 / 21 | 1.24 | 2 | 5.785 (4.859–6.768) |
| Large first page, second viewer | History compound | `LIMIT → FETCH → IXSCAN(conversation_createdAt_id_desc)` | 21 / 21 / 21 | 1.00 | 2 | 6.293 (5.183–7.653) |
| Membership hit | User + pair | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 1 / 1 / 1 | 1.00 | 0 | 2.526 (1.891–4.657) |
| Membership miss | User + pair | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 0 / 0 / 0 | — | 0 | 2.269 (1.882–2.842) |
| Viewer membership list | User + pair | `PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 500 / 500 / 500 | 1.00 | 3 | 11.753 (10.630–14.569) |
| Conversation recipients | User + pair | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 2 / 2 / 2 | 1.00 | 0 | 3.498 (2.491–8.012) |
| Sidebar peers | User + pair | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 20 / 41 / 20 | 1.00 | 1 | 3.459 (2.431–6.128) |

### Alternatives tested

| Query | Index configuration | Winning stages (root first) | Docs / keys / returned | Docs per returned | MongoDB ms | Driver ms (range) |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Membership hit | User only | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 499 / 499 / 1 | 499.00 | 7 | 10.690 (10.361–11.100) |
| Membership miss | User only | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 0 / 0 / 0 | — | 0 | 3.671 (3.088–6.176) |
| Viewer membership list | User only | `PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 500 / 500 / 500 | 1.00 | 7 | 31.633 (20.186–54.215) |
| Conversation recipients | User only | `PROJECTION_SIMPLE → COLLSCAN` | 40000 / 0 / 2 | 20000.00 | 227 | 252.732 (161.167–374.654) |
| Sidebar peers | User only | `PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 39500 / 39501 / 20 | 1975.00 | 303 | 295.698 (284.060–589.387) |
| Membership hit | User + pair + prefix | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 1 / 1 / 1 | 1.00 | 1 | 3.216 (2.289–4.704) |
| Membership miss | User + pair + prefix | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 0 / 0 / 0 | — | 0 | 2.270 (1.831–3.337) |
| Conversation recipients | User + pair + prefix | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1)` | 2 / 2 / 2 | 1.00 | 0 | 2.357 (1.951–3.677) |
| Sidebar peers | User + pair + prefix | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 20 / 41 / 20 | 1.00 | 2 | 4.208 (2.760–6.637) |
| Membership hit | User + prefix | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1)` | 1 / 1 / 1 | 1.00 | 0 | 2.244 (1.845–4.144) |
| Membership miss | User + prefix | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 0 / 0 / 0 | — | 1 | 2.510 (1.847–2.808) |
| Conversation recipients | User + prefix | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1)` | 2 / 2 / 2 | 1.00 | 0 | 3.172 (2.539–9.394) |
| Sidebar peers | User + prefix | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1)` | 40 / 41 / 20 | 2.00 | 2 | 4.679 (3.418–7.720) |
| Membership hit | Reverse pair + pair | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 1 / 1 / 1 | 1.00 | 1 | 2.636 (2.159–4.368) |
| Membership miss | Reverse pair + pair | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 0 / 0 / 0 | — | 0 | 3.053 (2.148–3.447) |
| Viewer membership list | Reverse pair + pair | `PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1_conversationId_1)` | 500 / 500 / 500 | 1.00 | 5 | 16.351 (12.925–24.488) |
| Conversation recipients | Reverse pair + pair | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 2 / 2 / 2 | 1.00 | 0 | 3.337 (2.524–7.784) |
| Sidebar peers | Reverse pair + pair | `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 20 / 41 / 20 | 1.00 | 2 | 5.266 (3.970–9.258) |
| Sidebar page 1 | Sort first | `PROJECTION_SIMPLE → SORT → FETCH → IXSCAN(_id_)` | 500 / 501 / 20 | 25.00 | 23 | 15.509 (10.551–72.085) |
| Sidebar offset 400 | Sort first | `PROJECTION_SIMPLE → SKIP → SORT → FETCH → IXSCAN(_id_)` | 500 / 501 / 20 | 25.00 | 21 | 10.051 (8.627–13.993) |
| Sidebar page 1 | ID first | `PROJECTION_SIMPLE → SORT → FETCH → IXSCAN(_id_)` | 500 / 501 / 20 | 25.00 | 23 | 15.258 (9.455–51.764) |
| Sidebar offset 400 | ID first | `PROJECTION_SIMPLE → SKIP → SORT → FETCH → IXSCAN(_id_)` | 500 / 501 / 20 | 25.00 | 17 | 10.419 (7.794–14.447) |

A second run added 1,000 memberships to an existing two-member conversation. The denied viewer still belongs to 500 other conversations. The pair bounds the miss to zero documents and keys. Two separate single-field indexes leave this miss scanning all 500 viewer memberships in the winning plan.

| Query | Index configuration | Winning stages (root first) | Docs / keys / returned | Docs per returned | MongoDB ms | Driver ms (range) |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Large-group denial | Baseline | `LIMIT → PROJECTION_SIMPLE → COLLSCAN` | 41000 / 0 / 0 | — | 89 | 98.736 (67.824–150.645) |
| Large-group hit | Baseline | `LIMIT → PROJECTION_SIMPLE → COLLSCAN` | 41000 / 0 / 1 | 41000.00 | 100 | 82.033 (73.329–204.071) |
| Large-group denial | User + pair | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 0 / 0 / 0 | — | 1 | 4.128 (2.575–13.854) |
| Large-group hit | User + pair | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 1 / 1 / 1 | 1.00 | 1 | 4.043 (2.813–14.581) |
| Large-group denial | User + prefix | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 500 / 500 / 0 | — | 17 | 9.746 (7.154–28.995) |
| Large-group hit | User + prefix | `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 1 / 1 / 1 | 1.00 | 1 | 3.858 (3.280–6.082) |

### Recommended definitions and costs

| Collection | Explicit index name and definition | Supported reads and measured storage |
| --- | --- | --- |
| `messages` | `conversation_createdAt_id_desc` → `{ conversationId: 1, createdAt: -1, _id: -1 }` | First page and cursor boundary, including timestamp ties. Large history drops from 30,000 to 26 examined docs and keys. The separate viewer filter still fetches skipped rows. Fixture allocation was 516,096 bytes. The existing 303,104-byte `conversationId_1` supplies equality, which the new index also supports as a prefix. Keep it for this rollout. Dropping it would require checking broader message workloads. Each insert and physical delete maintains one more key. Changes to content or `deletedFor` do not change these index keys. |
| `conversationmembers` | `userId_1` → `{ userId: 1 }` | Sidebar viewer membership and other viewer-only lookups. 40,000 examined docs become 500 docs and 500 keys. Allocated 372,736 bytes. `lastReadAt` still requires a document fetch. A standalone viewer index can lead the planner to a near-full scan for `userId: { $ne: viewer }`, so provision the conversation-led index first. |
| `conversationmembers` | `conversationId_1_userId_1` → `{ conversationId: 1, userId: 1 }`, non-unique | Exact membership authorization, conversation recipient enumeration and page-scoped peer reads. Authorization hit examines one document and key. Peer lookup examines 20 documents and 41 keys. Allocated 663,552 bytes. The conversation prefix supplies recipient lookup. Each membership insert or delete maintains both recommended indexes. Read-marker updates leave their keys intact. |

The two membership indexes add 1,036,288 allocated bytes on 40,000 rows. These are WiredTiger fixture allocations and key-maintenance estimates. Durable insert throughput, replication cost and deployment-size storage were outside this experiment.

Reject a separate `{ conversationId: 1 }` membership prefix alongside the pair. It costs 364,544 bytes in the prefix-only configuration and duplicates recipient coverage. Using it instead of the pair examines 40 instead of 20 peer documents, and its exact-pair lookup relies on residual filtering. Reject `{ userId: 1, conversationId: 1 }` as a replacement for the viewer index alongside the recommended pair. It still examines and fetches 500 rows for `lastReadAt`, with 942,080 bytes allocated against 372,736. The pair already provides exact authorization coverage. Neither membership candidate changes uniqueness or resolves pre-existing duplicate memberships.

Reject both sidebar sort candidates. The planner retains `_id_` with blocking `SORT` for both pages, at 500 documents and 501 keys examined. `{ updatedAt: -1, _id: 1 }` adds 507,904 bytes and `{ _id: 1, updatedAt: -1 }` adds 393,216 bytes. Both would maintain a key when message activity updates the conversation's `updatedAt`. Retain the existing ID lookup. Membership query improvements help the list independently of its conversation sort.

### Provisioning and rollback after explicit approval

1. Confirm the deployment target, database, collection names, MongoDB version and topology. Capture `listIndexes` including exact key order and options, check equivalent indexes, and capture deployment-representative unhinted baselines. Confirm staging plans, storage headroom, build privileges and replication health.
2. Use a controlled manual index build, one index at a time, via `db.getCollection(collection).createIndex(key, { name })` with the exact definitions above. Build the conversation-led membership index before the viewer index. Keep the schema and startup behavior as-is. Use the deployment's approved change window and monitor build resource use and replication lag.
3. Verify metadata, compare query plans and read/write latency, and rerun focused authorization, pagination, visibility, list and send checks. Database size, visibility density, account skew and warm cache can change plan choice and timing.
4. If an added index causes regressions, drop only that build by its exact name after rechecking metadata: `db.getCollection(collection).dropIndex(name)`. If reverting both membership indexes, drop `userId_1` first to avoid the measured standalone peer-plan regression. Recheck plans and latency. Keep all baseline indexes, especially idempotency, TTL and authentication indexes. No data migration or application rollback is required.

### Focused verification

The server TypeScript build passed. Nine targeted server cases passed for history ties and boundary deletion, viewer visibility, authorization and descriptor checks, list ordering, keyed index gating and concurrent/repeated sends. The initial isolated Node invocation hit sandbox `spawn EPERM`; the in-process test runner passed 9/9 and reported existing Mongoose `new` option deprecations. The MongoDB 8.2 disposable replica-set integration passed 1/1, including persisted delivery, retry convergence and transaction rollback. The trailing descriptor denial regression passed 1/1 on the client.

The corrected MongoDB 8.0.12 experiment passed direct database assertions for before/after result equality, complete two-viewer traversal of the tied 80-row history, membership hit/miss and counts, list order and deep offset, duplicate-key rejection and cross-sender key reuse. The first run collected its plans but failed the final cross-sender assertion because its fixture accidentally reused the original sender. The corrected run passed with a distinct sender. No hosted timing, browser or full-suite checks were run.

Suggested commit message

`docs(perf): validate MongoDB history and membership indexes for PERF-06`

## Phase 3C.1 — Production index provisioning preflight

**Initial preflight stopped before the first build.** The configured `server/.env` target connects to an Atlas replica set and selects `chatspark`, matching the database name in the Render rollout runbook. The live Render production service's effective database endpoint was unavailable for comparison. The local configuration and matching index inventory establish reachability, but do not independently establish that this is the database the live service uses.

### Operational checks

- MongoDB `8.0.40-patch-1d3ae863dea`, three replica-set members, writable primary and two healthy secondaries. Both secondaries were one second behind at the sampled instant. The authenticated account has `createIndex` privileges for both approved collections, confirmed without a write.
- Collection stats reported 319 messages (196,608 allocated bytes) and 24 memberships (36,864 allocated bytes). Database stats reported 385,024 allocated collection bytes and 520,192 index bytes. Atlas omitted filesystem usage and capacity, and rejected `serverStatus` with `AtlasError`. The preflight established collection size and sampled replication health. Storage headroom and live resource monitoring still need confirmation in Atlas.
- No matching names or equivalent key patterns were found. Zero index builds were submitted. Application code, schema and production user data were untouched.

### Index inventory at stop

| Collection | Observed indexes |
| --- | --- |
| `messages` | `_id_` on `{ _id: 1 }`, `conversationId_1` on `{ conversationId: 1 }`, `unique_message_sender_client_id` on `{ senderId: 1, clientMessageId: 1 }` with unique enabled and partial filter `{ clientMessageId: { $type: "string" } }`. |
| `conversationmembers`, `conversations` | `_id_` only on each collection. |
| `users` | `_id_`, unique `email_1`, sparse unique `username_1` and `normalizedUsername_1`, and unique `unique_oauth_provider_account` on `{ provider: 1, providerAccountId: 1 }` with partial filter `{ providerAccountId: { $type: "string" } }`. |
| `outboxsessions` | `_id_`, `expiresAt_1` on `{ expiresAt: 1 }` with `expireAfterSeconds: 0`. |
| `sockettickets` | `_id_`, unique `hash_1` on `{ hash: 1 }`, and `expiresAt_1` on `{ expiresAt: 1 }` with `expireAfterSeconds: 0`. |

The inventory matches Phase 3C's configured-target observation. All three approved indexes remain absent.

### Read-only plans

One bounded, unhinted `executionStats` sample per query against the configured Atlas target. A single sampled membership supplied the query inputs in memory. Only aggregate plan results were recorded. There are no post-build plans. Each command reported 0 ms at MongoDB's integer-millisecond resolution, which does not establish hosted application latency.

| Query | Winning stages | Docs examined / keys examined / returned |
| --- | --- | ---: |
| Initial history | `SORT → FETCH → IXSCAN(conversationId_1)` | 91 / 91 / 21 |
| Cursor history | `SORT → FETCH → IXSCAN(conversationId_1)` | 91 / 91 / 21 |
| Membership authorization hit | `LIMIT → PROJECTION_SIMPLE → COLLSCAN` | 1 / 0 / 1 |
| Conversation recipients | `PROJECTION_SIMPLE → COLLSCAN` | 24 / 0 / 2 |
| Viewer memberships | `PROJECTION_SIMPLE → COLLSCAN` | 24 / 0 / 5 |
| Sidebar peers | `PROJECTION_SIMPLE → COLLSCAN` | 24 / 0 / 5 |

### Verification and resumption

Focused server checks passed 9/9 for cursor pagination, visibility, membership and descriptor authorization, list ordering and keyed sends, with existing Mongoose option deprecation warnings. The trailing descriptor client regression passed 1/1. The MongoDB 8.2 disposable idempotency integration passed 1/1 for keyed delivery, concurrency and transaction rollback. No full suite or production user-data mutation was run.

Resume after confirming privately that live Render targets the configured Atlas cluster and establishing storage headroom and monitoring access. Refresh metadata and replication health before writing. Build and verify `messages.conversation_createdAt_id_desc`, then the non-unique `conversationmembers.conversationId_1_userId_1`, then `conversationmembers.userId_1`. Compare the bounded read-only probes and recheck every pre-existing index after provisioning.

No rollback is needed for this preflight. If a later build regresses, stop and report the exact index. After authorization, drop only the affected Phase 3C.1 index by name. If reverting both membership builds, remove `userId_1` before `conversationId_1_userId_1`. Preserve every pre-existing index.

Suggested commit message

`docs(perf): record Phase 3C.1 production index preflight`

### Production completion on Atlas M0

The owner confirmed that the configured URI matches live Render and accepted M0 monitoring limits. The resumed preflight used `atlasSize` for cluster-wide BSON plus index consumption, `dbStats` for the ChatSpark database and `collStats` for the two affected collections. Filesystem capacity and detailed infrastructure metrics remained unavailable. [Atlas free-tier commands](https://www.mongodb.com/docs/atlas/free-tier-commands/) · [Atlas storage limits](https://www.mongodb.com/docs/atlas/manage-clusters/)

Before the builds, cluster usage was 1,034,919 bytes (326,311 BSON and 708,608 indexes). The ChatSpark database reported 176,050 BSON bytes and 520,192 index bytes. The two target collections held 319 messages (157,900 BSON bytes) and 24 memberships (3,216 BSON bytes). Scaling the Phase 3C fixture allocations by row count estimated 3,363 bytes. That estimate understates small-index allocation overhead, so the headroom check budgeted 196,608 bytes (64 KiB per index, also exceeding ten times the scaled estimate). Available quota was 510,965,081 bytes against a conservative decimal 512 MB cap, enough for the sequential builds.

| Build order | Collection and index | Verified key | Allocated bytes | Build plus metadata check |
| --- | --- | --- | ---: | ---: |
| 1 | `messages.conversation_createdAt_id_desc` | `{ conversationId: 1, createdAt: -1, _id: -1 }` | 24,576 | 803 ms |
| 2 | `conversationmembers.conversationId_1_userId_1` | `{ conversationId: 1, userId: 1 }`, non-unique | 20,480 | 605 ms |
| 3 | `conversationmembers.userId_1` | `{ userId: 1 }` | 20,480 | 172 ms |

Each create command succeeded. Before advancing, metadata verification confirmed the new definition and compared all six tracked collections with the expected inventory. The table adds the only three entries to the inventory above. All pre-existing indexes and options were identical, including partial unique message idempotency, authentication uniqueness, and both zero-second TTL indexes. Both secondaries were healthy throughout the sampled checks, with 0–2 seconds of lag. Each check confirmed the writable primary and a successful database ping. Final cluster usage was 1,100,455 bytes, up 65,536 bytes in index allocation. No application schemas, automatic provisioning, credentials or production user data changed.

The six preflight plans reproduced with the same inputs reused for the post-build probes. Each comparison is one read-only, unhinted execution plan. All returned counts were unchanged.

| Query | Before → after winning stages | Documents / keys / returned, before → after | MongoDB ms, before → after |
| --- | --- | --- | --- |
| Initial history | `SORT → FETCH → IXSCAN(conversationId_1)` to `LIMIT → FETCH → IXSCAN(conversation_createdAt_id_desc)` | 91 / 91 / 21 → 24 / 24 / 21 | 0 → 0 |
| Cursor history | `SORT → FETCH → IXSCAN(conversationId_1)` to `LIMIT → FETCH → IXSCAN(conversation_createdAt_id_desc)` | 91 / 91 / 21 → 44 / 44 / 21 | 0 → 1 |
| Membership authorization | `LIMIT → PROJECTION_SIMPLE → COLLSCAN` to `LIMIT → PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 1 / 0 / 1 → 1 / 1 / 1 | 0 → 0 |
| Conversation recipients | `PROJECTION_SIMPLE → COLLSCAN` to `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 24 / 0 / 2 → 2 / 2 / 2 | 0 → 0 |
| Viewer memberships | `PROJECTION_SIMPLE → COLLSCAN` to `PROJECTION_SIMPLE → FETCH → IXSCAN(userId_1)` | 24 / 0 / 5 → 5 / 5 / 5 | 0 → 0 |
| Sidebar peers | `PROJECTION_SIMPLE → COLLSCAN` to `PROJECTION_SIMPLE → FETCH → IXSCAN(conversationId_1_userId_1)` | 24 / 0 / 5 → 5 / 12 / 5 | 0 → 0 |

Millisecond resolution and the single sample do not establish a latency improvement or regression. The production checks found no increase in documents examined. The previously passed focused regressions were not rerun because only indexes changed. Detailed resource telemetry, hosted application latency and sustained write throughput were not measured.

No rollback was triggered. If a deployment regression warrants rollback, stop and identify the affected new index. After authorization, drop only the affected index by its exact name. If reverting both membership indexes, drop `userId_1` before `conversationId_1_userId_1`, then verify metadata, query plans and database health.

Suggested commit message

`docs(perf): record production MongoDB index provisioning`

## Phase 4 — Message delivery performance

PERF-07 only. **Performance implementation blocked by an existing index lifecycle integrity defect.** The audit's per-send premise is stale. The only delivery-related `listIndexes` call is in `requireSubmissionIndex`, which remembers successful validation for the current Mongoose `Db` object. Normal warm sends already pay zero metadata commands. Concurrent calls on an unverified handle can each validate because no in-flight result is shared.

### Delivery path and safety boundary

REST submissions and outbox replay call `createMessage` through `submitMessage`. Socket submissions call the same service, then emit canonical confirmation or viewer-scoped delivery. The service validates the sender, membership and block policy first. Keyed submissions require the named visible partial unique index `unique_message_sender_client_id` on `{ senderId: 1, clientMessageId: 1 }`, with the string-type filter on `clientMessageId`. Its schema declaration opts out of automatic creation. The lookup hints the index by name. Canonical retries reauthorize and compare the fingerprint and reply target. New keyed sends use a majority transaction for the message and conversation summary. Replay checks the exact outbox issuance and transition before entry and updates the outbox scope inside the transaction. Legacy unkeyed delivery bypasses the keyed gate.

Startup opens the Mongoose connection without validating this index. Its connection event handlers log state and do not invalidate readiness. Failed metadata matching is not cached and returns `MESSAGE_INDEX_UNAVAILABLE` (503). A driver command error surfaces through the existing generic transport failure path. A new `Db` object revalidates. Neither an existing `Db` handle nor a successful named hint proves the current index definition.

### Disposable baseline

MongoDB 8.2 loopback single-node replica set. Three rounds per workload size and mode. Timed HTTP acknowledgement covers request through full response body with the existing controller and service; the test harness injects authenticated fixture identity and supplies the existing test Socket.IO instance. It excludes external authentication, gateway, browser queue scheduling and hosted network. The rollback and canonical socket delivery scenarios ran separately in the same fixture. Driver command counts cover measured requests, including retried transaction attempts and replay's post-response recipient reads. Setup inserts, monitoring heartbeats and verification queries are excluded. Transaction duration includes driver retries through commit. Latencies are per request and command counts are per round, each displayed as median (min–max).

Sequential and concurrent modes submit independent keys to the same conversation. Retry repeats one seeded key per round and receives HTTP 200 without a new transaction. Offline replay submits pending keys through the outbox HTTP controller and receives HTTP 201 for first persistence. The replay regression separately retries a canonical row and verifies retirement rejection.

| Submissions | Mode | Metadata commands | Database commands | Persistence ms | HTTP ack ms | New / retry acks across rounds |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Sequential | 0 | 9 (9–9) | 23.97 (20.65–34.56) | 89.57 (85.69–89.77) | 3 / 0 |
| 1 | Concurrent | 0 | 9 (9–9) | 26.99 (17.41–41.66) | 95.11 (64.64–99.83) | 3 / 0 |
| 1 | Duplicate retry | 0 | 13 (13–13) | — | 91.32 (62.8–135.04) | 0 / 3 |
| 1 | Outbox replay | 0 | 13 (13–13) | 24.06 (18.42–27.65) | 68.7 (63.54–73.32) | 3 / 0 |
| 10 | Sequential | 0 | 90 (90–90) | 20.07 (14.88–41.48) | 63.83 (46.67–100.02) | 30 / 0 |
| 10 | Concurrent | 0 | 219 (195–222) | 502.74 (104.68–650.16) | 751.92 (337.11–963.57) | 30 / 0 |
| 10 | Duplicate retry | 0 | 130 (130–130) | — | 54.36 (45.07–112.57) | 0 / 30 |
| 10 | Outbox replay | 0 | 130 (130–130) | 19.07 (16.74–41.09) | 60.29 (50.47–137.42) | 30 / 0 |
| 50 | Sequential | 0 | 450 (450–450) | 15.67 (12.02–75.82) | 50.9 (37.81–126.91) | 150 / 0 |
| 50 | Concurrent | 0 | 3708 (3081–4119) | 8034.11 (420.31–12015.66) | 9225.43 (1542–13412.64) | 150 / 0 |
| 50 | Duplicate retry | 0 | 650 (650–650) | — | 49.73 (38.7–89.23) | 0 / 150 |
| 50 | Outbox replay | 0 | 650 (650–650) | 16.68 (13.55–45.29) | 56.37 (48.87–162.88) | 150 / 0 |
| 100 | Sequential | 0 | 900 (900–900) | 15.41 (10.87–52.3) | 58.28 (39.3–111.84) | 300 / 0 |
| 100 | Concurrent | 0 | 10611 (10551–11430) | 24403.99 (895.16–37805.22) | 26938.22 (2758.63–39508.17) | 300 / 0 |
| 100 | Duplicate retry | 0 | 1300 (1300–1300) | — | 60.43 (35.8–112.19) | 0 / 300 |
| 100 | Outbox replay | 0 | 1300 (1300–1300) | 21.92 (15.97–195.98) | 68.66 (50.96–335.7) | 300 / 0 |

All completed warm workload rounds had zero unintended duplicate rows. The same-conversation concurrent workload hit transaction contention and driver retries. Its latency and command volume do not measure index metadata overhead.

The 16 measured cases include 1,449 successful new acknowledgements and 483 duplicate retry acknowledgements. Rejected probes were measured separately. A fingerprint conflict returned 409 in 67.23 ms after 13 find commands. A nonmember submission returned 404 in 13.62 ms after one find. Neither issued metadata commands or wrote a message.

### Focused regression and lifecycle results

- The existing disposable replica-set scenarios passed inside the extended fixture, covering missing-index rejection, six identical concurrent submissions converging on one row, conflicting fingerprints, transaction rollback and retry, bidirectional canonical Socket.IO delivery, stored history, outbox retry and retirement. A second sender using the same client message ID persisted independently. The final extended fixture passed 1/1. The first benchmark attempt had a missing outbox session field in the HTTP harness. After correcting it, the combined run reported 15 completed cases before its 240-second overall test deadline. The remaining 100-item outbox case and lifecycle checks passed in a fresh fixture using the same request setup.
- After an explicit disconnect and reconnect, the service observed a new database handle. Ten overlapping cold submissions issued ten `listIndexes` calls and 241 total database commands. Acknowledgement was 1,074.79 ms (592.70–1,252.80). A fixture barrier synchronized entry to validation to make the overlap reproducible. This is one contention run, not a stable cold latency estimate.
- Hiding the required index in place and later dropping it both caused the warm process's named lookup to fail with driver code 2 before insertion. No metadata was refreshed. After a fresh connection, missing and non-unique definitions returned `MESSAGE_INDEX_UNAVAILABLE`. Restoring the correct index allowed a subsequent attempt to succeed.
- **Integrity blocker.** With the cache warm, replacing the required index with a non-unique index under the same name on the disposable database yielded two committed rows and different canonical IDs for the same sender and client message ID under concurrent submission. Neither request reread metadata. The test synchronized the two transaction entries after their lookup misses. The hint still resolved and the replacement no longer enforced uniqueness. No such change or test was made in production.

### Options and approval gate

| Option | Finding |
| --- | --- |
| Startup check | Shifts the cold read earlier. A successful startup check can become stale after DDL. |
| Share an in-flight check | Could reduce overlapping cold validations to one operation per generation, with rejection and retry handled explicitly. No warm saving, and it depends on a safe definition of index readiness. |
| Connection-scoped readiness | Already implemented using a Mongoose database handle. A new handle revalidates. Catalog changes can occur on the same handle. |
| Bounded cache or revalidation after reconnect | Revalidation narrows some stale intervals. A TTL leaves a window before expiry, and same-handle catalog changes need no reconnect. A connection change during validation must also fence stale completions. |
| Validate per send | Adds back a metadata command and detects an already-invalid catalog at the time of inspection. It does not make metadata inspection atomic with the later insert. MongoDB disallows `listIndexes` inside a transaction. [MongoDB transaction operation limits](https://www.mongodb.com/docs/manual/core/transactions-operations/) |

The proposed operational contract for approval is to keep the required index immutable while keyed traffic is enabled. Use a runtime database principal without index or collection DDL privileges. Require a maintenance procedure that fences keyed REST, Socket.IO and outbox writes across all instances, drains in-flight transactions, verifies the exact index, and opens traffic only after fresh validation on every instance. With that contract in place, a shared in-flight gate could key readiness to the confirmed connection generation, discard stale completions and clear rejected checks for the next eligible attempt. If online idempotency-index changes must be supported, a separate transaction-backed uniqueness design requires its own approval and validation.

No application change, optimized after-run, production database action, or changelog entry. No full suite or hosted timing was run. Driver reconnect after replica-set failover while retaining the same handle was outside the fixture.

Suggested commit message

`docs(perf): measure keyed delivery and document idempotency index drift`

## Phase 5A — Socket authentication and registration performance

PERF-08 only. The original reconnect cost remains, but the current implementation already coalesces duplicate startup and registration. No measured operation justified an application change. The Phase 4 idempotency index lifecycle finding remains unresolved.

### Current connection path

- The server-rendered chat shell validates the runtime backend origin. Engine.IO connects directly to that origin. The gateway handles HTTP ticket issuance. The owner disables Socket.IO Manager reconnection, serializes attempts, clears buffered packets, and uses jittered backoff with a five-failure limit, terminal failure, and manual Retry. A recent healthy connection does not clear failure history until it has been stable for 30 seconds. Repeated browser events and concurrent startup calls share the owner.
- Ticket issuance verifies the credential and expected account/issuance headers, checks current account existence, then inserts a short-lived ticket. Redemption atomically deletes a matching unexpired ticket, checks the original credential deadline, and brackets the deletion-room join with account existence checks. An account deletion broadcasts disconnect after commit. The transport also enforces session expiry before application packet handling. This phase retains the documented logout limitation for previously issued JWTs or unredeemed tickets. See [socket session semantics](SOCKET_EVENTS.md).
- Each live epoch shares one registration promise between connect and recovery. The server also shares in-flight registration and acknowledges repeated registration without another read after success. Registration uses one lean privacy projection. The presence snapshot is in-memory. Closing the last socket writes `lastSeen`, a presence state transition.
- Registration and current room authorization gate connected recovery. Room selection rechecks membership and block policy. Authorized REST reads and the trailing descriptor precede current-epoch send readiness. Profile and presence are independent. The outbox replays only after synchronized recovery and retains its independent authorization checks.

### Local before measurements

Existing local Next.js production build in Chromium, compiled production socket handlers, and MongoDB 8.2.5 on loopback in a disposable database. The test mounted real account credential verification, ticket issuance, socket redemption, registration and room selection with synthetic credentials and fixture data. The browser REST recovery responses were fixture responses. This bypassed production proxy latency and ticket rate limiting. Direct Engine.IO polling used the intended backend origin. A separate browser regression verifies the direct routing and offline replay behavior. No database traffic reached production.

The scenario clock starts at first navigation, link interruption, or restart trigger. The rapid case closes the new transport again before a stable interval. The active case closes it a third time in those rounds and retains a nonempty draft, so observed readiness includes escalated backoff. `Recovery start` is the first recovery list request after the authorized room acknowledgement. `Send-ready` is the enabled send button with a draft and rendered history. Rows without an active conversation have no send-ready time. For two tabs, request and database counts are combined and recovery start records the first tab.

| Scenario | Trials | Ticket requests | Namespace auth attempts | Redemptions | Register events | MongoDB commands |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial authenticated chat | 3 | 1 | 1 | 1 | 1 | 6 |
| Normal reconnect | 3 | 1 | 1 | 1 | 1 | 7 |
| Rapid repeated disconnect | 3 | 1 | 1 | 1 | 1 | 7 |
| Reconnect with active conversation | 3 | 1 | 1 | 1 | 1 | 12 |
| Two concurrent tabs, same account | 3 | 2 | 2 | 2 | 2 | 12 |
| Backend listener restart | 3 | 1 | 1 | 1 | 1 | 7 |
| Expired credential reconnect | 3 | 1 | 0 | 0 | 0 | 1 |
| Backend process restart with active conversation | 3 | 3 | 1 | 1 | 1 | 22 |

| Scenario | Trigger to first ticket ms | Issuance ms | Ticket response to middleware ms | Socket auth ms | Register handler ms | Trigger to recovery ms | Trigger to send-ready ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial authenticated chat | 1131.9 (1047.6–3014.2) | 67.0 (17.0–167.8) | 51.3 (42.9–76.2) | 43.9 (39.1–72.7) | 15.0 (11.3–61.0) | 1368.0 (1361.7–3341.2) | — |
| Normal reconnect | 1115.5 (1029.3–1194.7) | 26.5 (21.9–34.5) | 19.7 (10.4–24.5) | 25.6 (11.4–27.1) | 6.5 (5.9–34.0) | 1284.3 (1183.7–1297.3) | — |
| Rapid repeated disconnect | 1785.4 (1555.5–1837.3) | 14.6 (13.9–23.6) | 16.9 (11.4–18.9) | 16.3 (11.4–17.9) | 7.5 (7.3–7.8) | 1908.0 (1686.5–1930.7) | — |
| Reconnect with active conversation | 4142.6 (3414.8–4389.0) | 23.4 (16.9–37.9) | 17.3 (12.8–20.5) | 33.4 (14.8–106.5) | 7.0 (5.5–7.4) | 4345.6 (3574.7–4642.5) | 4447.2 (3712.1–4789.0) |
| Two concurrent tabs, same account | 1425.7 (1391.2–1542.4) | 93.9 (70.0–209.2) | — | 64.3 (23.7–147.7) | 34.7 (6.3–95.2) | 1849.8 (1743.7–2010.3) | — |
| Backend listener restart | 1292.2 (1045.5–1352.7) | 16.1 (14.6–16.5) | 14.5 (14.2–20.3) | 18.0 (13.2–18.1) | 9.3 (6.1–14.2) | 1404.7 (1160.8–1460.5) | — |
| Expired credential reconnect | — | 7.3 (3.9–13.9) | — | — | — | — | — |
| Backend process restart with active conversation | 1091.0 (824.6–1267.0) | 24.0 (15.9–63.2) | 97.3 (81.8–98.6) | 81.9 (75.0–117.7) | 17.8 (10.9–18.0) | 6967.1 (6946.7–8158.6) | 7139.0 (7045.8–8293.7) |

Each timing is median (min–max). Issuance, middleware authentication and registration are separate server spans. Ticket response to middleware includes HTTP response handling, browser scheduling and Engine.IO negotiation. Trigger-to-ticket includes the browser startup or retry delay. Tab-level transport pairing was omitted for the concurrent trial because ticket and connection completion can arrive in different orders. The expired credential rendered sign-in in 2118.5 (1852.1–2655.4) ms, performed no ticket insertion, and issued no redemption or registration. Its one MongoDB command was the last-socket presence write. Authorization denial, REST recovery responses and the browser poll cadence contribute to observed readiness.

The six-command connection consists of four user reads, one ticket insert and one atomic ticket redemption. The user reads cover HTTP credential account existence, both handshake checks, and registration privacy. A reconnect adds one last-socket `lastSeen` write. Active-room authorization adds two member reads, one conversation read and two user block-policy reads. Two tabs independently consume two tickets and do 12 commands. Four overlapping registration events on a single real socket produced one server privacy lookup. An expired token fails before the account lookup. Missing, expired, previously consumed and concurrently consumed tickets were exercised against the disposable database.

The backend process restart variant stopped and re-created a separate process running the compiled Socket.IO handlers with a new MongoDB client while the local HTTP fixture stayed available. There were three browser transport attempts per trial, two while the listener was unavailable. Only the successful attempt reached namespace middleware, consumed a ticket and registered. Each trial ran 22 MongoDB commands, including six existing-collection create attempts from model initialization and four commands for the two unsuccessful transport starts (an account read and ticket insert each). This exercise models a reachable ticket HTTP path during a socket process restart. It does not predict ticket issuance during a full hosted Express outage. An earlier back-to-back restart within the same short-lived owner exhausted its available retry budget. Fresh owners were used for each measured trial and all three recovered the active conversation.

### Optimization decision

| Opportunity | Evidence and decision |
| --- | --- |
| Coalesce socket startup and registration | A single startup per owner and one browser registration per new epoch were observed. The server duplicate-registration probe already converges to one privacy query. Multiple tabs have distinct live socket owners. |
| Remove account reads or combine validation phases | Ticket issuance, pre-join account verification, post-join deletion-race recheck, and registration observe different boundaries. Removing a check or sharing its result across a reconnect changes freshness and requires a separately approved safety design. |
| Reduce projection and hydration | Account existence uses a lean ID lookup and registration already uses a lean privacy projection. Ticket redemption hydrates one small ticket document. A projection or lean result would leave the atomic operation count unchanged. The measured spans do not isolate a meaningful hydration cost. |
| Skip repeated presence work | The snapshot does no database queries, and duplicate presence initialization is already suppressed within an epoch. Moving session privacy across epochs would risk stale policy. |
| Shorten serial setup or reuse tickets | Ticket authorization and one-time redemption must precede a registered transport. Recovery must still check the active room and dynamic authorization. The measured rapid restart delay accumulated primarily before ticket issuance. Changing retry pacing or attempting recovery early would change existing behavior. |

### Focused verification

- Production-build Chromium with disposable MongoDB passed the three-trial browser timing fixture and its valid, invalid, expired, reused and concurrent redemption checks. It also verified one privacy lookup for concurrent registration, presence snapshot and unauthorized room rejection. The original fixture needed a fresh synthetic transition after each expiration before repeating the scenarios.
- Five server checks passed for pre/post room existence checks, account deletion disconnect after commit, authenticated room handling, presence privacy and outbox retirement. Five client socket checks passed for fresh tickets, logout while a ticket is pending, duplicate startup, terminal Retry and account replacement with a held registration acknowledgement. Five recovery checks passed for stale acknowledgements, registration denial, trailing descriptor denial and authorized operation after reconnect. The server run reported an existing Mongoose deprecation, and the Node client tests reported the experimental MockTimers notice.
- The scoped original production-build Chromium run passed all four reported tests, including direct polling origin, delayed logout, held recovery and queued replay after reconnect. MongoDB command counts in the timing tables exclude mocked REST recovery DB work. Hosted timings, cluster failover, cross-region transport, and full suites were outside scope.

No application changes or optimized after-run. Production indexes, message idempotency and recovery behavior were untouched.

Suggested commit message

`docs(perf): measure socket authentication and reconnect readiness`

## Phase 5B — Protected-page initialization performance

PERF-09 review found no safe redundant authentication work within one verified document lifecycle. A fresh page performs one no-store `/api/auth/identity` request before the browser session becomes active. The request binds the HttpOnly credential, account, issuance and durable transition. The identity-free protected shell remains visible until that check succeeds. Sharing the check from sign-in/OAuth across the subsequent hard navigation would require carrying a verified result across documents, which is not an approved freshness design. Session results are not cached for that purpose.

After verification, the chat starts its owned socket lifecycle. Ticket issuance and redemption precede registration. Recovery waits for registration and authorized active-room selection, then starts conversation list, selected history and block-policy reads in parallel. The selected descriptor follows those results. Send readiness waits for the descriptor and current recovery ownership. Profile refresh is independent and nonblocking. No duplicate profile/onboarding request or component work was demonstrated that could be removed safely. Socket and recovery ownership, masking and authorization checks remain unchanged.

### Measurements and limits

A seven-run Chromium fixture on the existing local production build measured conversation selection after an already authenticated page. The first conversation's visible-history and send-ready observations had medians of 861 ms and 861 ms, with ranges 754–1,082 ms and 754–1,187 ms. Startup registration acknowledgement median was 31 ms (27–33 ms). The fixture uses synthetic REST responses with controlled delays and is not an end-to-end protected-page measurement. These values cannot be compared as a protected startup before/after.

The available route-guard fixtures passed but do not collect reliable per-stage request counts or timings. This run therefore did not establish comparable repeated timings for homepage-to-chat, sign-in-to-chat, direct navigation, refresh, profile return, a second tab, expiry or guest access. JavaScript transfer size and complete request waterfalls were also not captured. Cold backend effects were not measured. No optimized run exists because no safe change was justified. Existing route code shows one identity verification per fresh document, and a second tab independently verifies its own session.

Focused checks passed: built protected-shell integration 2/2, scoped production Chromium auth checks 3/3, and six targeted client session/socket/recovery tests. The existing Chromium switch fixture passed 1/1 with seven timing iterations. No application source, changelog, session protocol, recovery behavior or production database was changed. Full suites and a new production build were not run.

Remaining limitation: PERF-09 end-to-end startup timing needs a dedicated instrumented production-browser fixture that records identity and startup requests without bypassing the real server session gates. Any future optimization must retain one fresh verification per document and account/issuance/transition checks unless a separate safety design is approved.

Suggested commit message

`docs(perf): assess protected page initialization for PERF-09`

## Phase 6 — Offline and memory performance

PERF-10, PERF-11 and PERF-14 were reviewed against the current IndexedDB, outbox, snapshot and message-store implementations. No application changes were made. The existing durable outbox, offline snapshot policy, session fencing, authorization, message ordering and Phase 4 index lifecycle behavior are unchanged.

### PERF-10 — Outbox operation baseline

The current worker opens and closes IndexedDB for each storage helper. In an idealized successful serial drain with N already queued rows, no external wakes and the existing one-item-per-pass pacing, each delivered row causes three whole-partition read transactions: refresh before the lock, authoritative `getAll` while holding the lock, and refresh after delivery. A final empty wake adds one read. Each delivered row uses two strict write transactions (`sending`, then `sent`) and one authenticated HTTP submission. The initial online key provisioning is one separate request when no key is already in memory.

| Queued and successfully delivered rows | Read transactions (`3N+1`) | Strict write transactions (`2N`) | IndexedDB opens (`5N+1`) | HTTP message submissions | Minimum intentional spacing, first to last submission |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 4 | 2 | 6 | 1 | 0 ms |
| 10 | 31 | 20 | 51 | 10 | 4.5 s |
| 50 | 151 | 100 | 251 | 50 | 24.5 s |

These are source-derived counts, not timed fixture observations. They exclude the reads and strict insert writes used when initially enqueuing those rows, database initialization, extra wakes/retries, and browser key provisioning unless noted. The 500 ms timer is deliberate serial pacing. No representative per-ack or total replay latency, crypto cost or storage duration was captured. A pre-lock read cannot authorize delivery because cross-tab state can change before lock acquisition. The under-lock read and strict `sending` write remain required. Removing post-delivery refresh would need a tested local state update and cross-tab reconciliation path. Neither change was justified without measured storage or acknowledgement cost. Delivery remains serial.

### PERF-11 — History retention

The message store retains all loaded pages and cursors for each visited conversation for the current session. Pages are fetched in 50-row units, but the number of conversations and older pages has no cap. With one initial page per visited conversation, 1, 10 and 50 visited conversations retain 50, 500 and 2,500 canonical rows respectively, before pagination or optimistic rows. This is a source-derived count model, not a measured heap result. Drafts remain in the mounted chat container by conversation and are also unbounded. Withdrawal and private-removal observations are individually bounded to 512 IDs each; in-flight history observations cap at 512 and overflow triggers an authorized reread.

No browser heap measurement or repeated 1/10/50 conversation fixture was available. Evicting an inactive page requires resetting its cursor and controlling when retained rows become visible during a re-fetch. Evicting a full inactive history would also discard its loaded reading anchor. A bounded policy therefore needs an explicit re-entry, masking and scroll-restoration contract. No safe threshold or meaningful memory gain was established, so no history, pending-row, draft or reconciliation state was evicted.

### PERF-14 — Snapshot operations

Explicit save currently performs the authorized history request followed by the authorized conversation-list request. It then filters withdrawal/private-deletion observations, serializes at most 50 rows and 1 MiB, generates an ephemeral non-extractable key, encrypts, and commits one snapshot in one IndexedDB readwrite transaction. Opening performs one ownership/freshness check, one IndexedDB readonly transaction, AES-GCM decryption and JSON parse. Retirement performs one readwrite transaction that reads the `latest` row and conditionally deletes only a matching snapshot ID. Counts are source-derived; operation durations were not measured.

The two save reads are independently authorized but sequence provides a later second authorization observation before serialization and storage. Starting them concurrently would move that final observation earlier for one request. The explicit freshness requirement rules out that optimization without a separate design. Transaction merging is not applicable across the two server reads, and combining them in IndexedDB would not reduce the one-write snapshot commit or one-read open. Snapshot behavior and its approved policy remain unchanged.

### Verification and disposition

This phase used source inspection and operation-count derivation only. No new production build, browser workload, heap profile or focused test was run. Existing offline/security regressions from the implemented outbox and snapshot phases remain documented in [offline progress](OFFLINE_PROGRESS.md); they were not rerun because application behavior did not change. Full suites were not run. A dedicated fixture is still needed for measured 1/10/50 replay timing and IndexedDB counts, reliable heap snapshots after 1/10/50 conversation visits and pagination, and save/open/retirement duration. No changelog or architecture behavior update is applicable.

Suggested commit message

`docs(perf): assess offline storage and history retention`

## Phase 7 — Hosted performance measurement

This phase used headless Chromium with DevTools network events against `https://chatspark-dev.vercel.app/`. The profile was new and unauthenticated. The probe recorded only route paths, request statuses/counts, response timing, and resource sizes. It did not read response bodies except the public health JSON, and did not submit private requests or messages.

### Deployment verification

The local checkout is at `746f485` (`fix(chat): route Socket.IO to the backend and bound recovery`), with the earlier participant-page optimization at `4940a1f`. The working tree contains documentation changes from the performance phases. No Vercel project link or Vercel/Render CLI is available locally, and public response metadata did not expose a deployment commit ID. The local Next build ID does not prove what is deployed. Therefore the frontend and backend deployed revisions, including accepted optimizations, could not be verified.

### Anonymous hosted samples

One first navigation in a clean browser profile was recorded separately. Five subsequent homepage reloads used the warm browser cache. `/chat` was visited directly five times without an authenticated session; each visit ended at `/sign-in`. These are not authenticated protected-chat startup timings.

| Scenario and samples | Document TTFB median (range) | FCP median (range) | Load event median (range) | JS transfer | Other observations |
| --- | ---: | ---: | ---: | ---: | --- |
| Homepage, first clean-profile navigation (1) | 692 ms | 1,572 ms | 1,647 ms | 181,236 bytes; 540,954 decoded JS bytes | 25 requests, all 200 |
| Homepage, warm reload (5) | 182 ms (51–279) | 388 ms (292–640) | 333 ms (235–481) | 0 transferred JS bytes on each warm reload; 540,954 decoded bytes | 25 requests per sample, all 200 |
| Direct `/chat`, unauthenticated (5) | 138 ms (73–259) | 560 ms (492–796) | 398 ms (239–696) | First sample transferred 48,504 JS bytes; warm repeats transferred 0 | 28 requests per sample; final path `/sign-in`; zero `/api/auth/identity` requests |

Five sequential `GET /api/gateway/health` calls returned 200 and `{ reachable: true }`. Full response durations were 1,570, 593, 722, 530 and 499 ms: median 593 ms, range 499–1,570 ms. The first observed call was slower, but there is no instance or deployment telemetry to label it a natural cold start. The health endpoint is database-free, so these results say nothing about MongoDB readiness or Atlas query latency. The route duration also includes browser-to-Vercel and Vercel-to-Render work; it cannot isolate those layers.

### Authenticated scenarios and attribution

No explicitly approved test account or browser session was available. I did not create an account or send production messages. Sign-in-to-chat, authenticated conversation-list loading, first selection, switching, send acknowledgement, socket reconnection, recovery-to-send readiness, session verification counts for an authenticated session, and authenticated request waterfalls remain unmeasured. No production database or service was modified or stopped. No load test or continuous keep-alive was run.

The public cold-to-warm difference shows that server response and browser cache state affect navigation time, but does not distinguish CDN/Vercel execution, browser scheduling, rendering, or Render startup. The slow first health response is consistent with a possible warm-up effect only; it is not evidence of a Render cold start. No MongoDB query span is observable from these public requests.

### Final performance disposition

Completed application performance work remains: chat rich-rendering bundle reduction (PERF-01), scoped chat subscriptions (PERF-05), batched receipt handling (PERF-04), page-scoped participant work (PERF-03), and the three provisioned MongoDB history/membership indexes (PERF-06). Phases 4, 5A, 5B and 6 found no justified safe application optimization for PERF-07, PERF-08, PERF-09, PERF-10, PERF-11 or PERF-14. PERF-12 is only partially measured here. The Phase 4 idempotency-index lifecycle integrity finding remains unresolved.

Remaining user-impact items, ranked by impact and evidence:

1. **Authenticated chat and delivery latency is unknown.** These are the key user journeys, but require an approved account/session and designated test conversation.
2. **Public first navigation is slower than warm reloads.** The single clean-profile homepage load was 1.65 s versus a 333 ms warm median. This is one cold browser sample, so it does not identify an application or hosting bottleneck.
3. **Public gateway health responses are variable.** Median 593 ms and range 499–1,570 ms, but the database-free endpoint and absent host telemetry prevent attributing the variance to Render startup or any database work.

No further optimization is justified by the available hosted evidence. Obtain an approved test account/session and deployment revision metadata before extending authenticated measurements. No full test suites or application changes were made.

Suggested commit message

`docs(perf): record hosted measurements and remaining performance limits`
