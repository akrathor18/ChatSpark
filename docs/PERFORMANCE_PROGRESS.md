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
