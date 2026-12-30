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
