# Changelog

All notable changes to ChatSpark will be documented
in this file.

## [Unreleased]

### Added
- Add server-side OAuth diagnostics that distinguish Google exchange conflicts and classify recognized GitHub callback failures using allowlisted fields.
- Add encrypted durable outgoing messages with a separately server-protected, session-scoped key, cross-tab delivery fencing and canonical idempotent confirmation.
- Save an explicitly opted-in, encrypted read-only chat snapshot for the current verified browser session.
- Add sender-scoped message idempotency with atomic MongoDB message and summary writes.
- Add a versioned IndexedDB foundation for session-owned conversation, message and outbox metadata.
- Track HTTP and socket reachability independently with a public, no-store health probe and session-owned socket reconnect backoff.
- Project documentation for coding agents.
- AGENTS.md with development guidelines.

### Changed
- Provision production MongoDB indexes for message history and conversation membership lookups.
- Load sidebar participants only for conversations on the requested page.
- Apply read receipts in one message-store update and fetch only the message IDs, sender IDs and privacy preferences needed by the receipt handler.
- Keep inactive conversation updates from remapping active chat history or rerendering the chat window.
- Load Markdown and syntax highlighting on demand in chat, and keep ordinary message text on the lightweight rendering path.
- Refine the approved chat layout with tighter message groups, hover and focus actions on desktop, long press on touch, and compact connection feedback.
- Make Settings fields easier to distinguish and keep the mobile Save action visible while profile edits are pending.
- Shorten the empty conversation greeting and let starters fill an empty draft without sending.
- Redesign Settings as a category workspace with separate profile identity, clearer password feedback, and unsaved change protection.
- Refresh conversation navigation, message presentation and the composer, with dedicated mobile views, conversation drafts and accessible message actions.
- Redesign the public homepage around a sample conversation, highlighted code, privacy controls, and a clearly labeled unreleased offline messaging preview.
- Gate private chat visibility and durable outbox replay on completed reconnect authorization and current server-state recovery.
- Preserve typed frontend API failure details, including retry timing, while keeping existing error displays and session redirects.

### Fixed
- Connect chat directly to the API backend for Socket.IO, bound automatic retries, and release stalled recovery attempts while keeping sending gated on synchronization.
- Prevent sign-in and sign-up forms from flashing while the browser verifies a returning session.
- Let authorized online sends resume while optional profile and presence refreshes are pending.
- Keep Google and GitHub callbacks on the verified application credential handoff when the shared NextAuth callback URL changes.
- Redirect verified sessions away from sign-in and sign-up, and locked protected sessions to sign-in.
- Show conversation starters only after current authorized history confirms that the conversation is empty.
- Match Settings controls to supported browser alerts and remove inactive composer attachment controls.
- Keep login and registration free of routine session notices after logout.
- Show actionable send failures and log delivery codes without logging message content or connection details.
- Keep the chat layout and composer mounted during reconnect checks, masking private content until authorization and refresh complete.
- Preserve the active chat on tab changes, check canonical history after an uncertain send, and show offline delivery issues where users can act on them.
- Allow the authentication gateway and OAuth exchange to use loopback HTTP when explicitly enabled for a local production build.
- Reconcile pending messages with canonical sender confirmations and history using a stable client message ID.
- Preserve the visible message position across older-history prepends with measured row spacing and canonical anchor compensation.
- Prevent skipped messages at equal-timestamp history boundaries and preserve live updates while loading older pages.
- Prevent Socket.IO from replaying chat events after a disconnect, preserve rejected drafts, and show unconfirmed sends as delivery unknown.
- Debounce username availability checks and cancel superseded requests in profile and onboarding.

### Security
- Resume interrupted IndexedDB cleanup after reload while protecting the currently eligible session partition.
- Reconcile failed Delete Chat operations through an authorized list read, preserving withdrawal observations and concurrent conversation updates instead of restoring captured sidebar plaintext.
- Enforce presence privacy in conversation and public-profile responses, and clear retained timestamps when authoritative participant data omits them.
- Bind Message Info requests and their rendered results to the current conversation, message, opening and session.
- Scope reply and inline edit selections to canonical conversation and message IDs, and invalidate affected composer state on confirmed withdrawal or private deletion.
- Clear confirmed withdrawn text from loaded messages, reply previews and affected sidebar and composer state, including history requests already in flight.
- Allowlist message and reply fields, enforce viewer-specific reply visibility in REST and socket payloads, and resolve conversation previews from visible canonical messages.
- Persist local sign-out across tabs and browser restarts, require verified credential issuance for private requests, and serve identity-free protected route shells.
- Isolate private browser state by verified account and session generation, and enforce the issuing session lifetime on sockets.
- Keep backend JWTs out of browser auth responses and redirect URLs using a same-origin gateway and server-set session cookies.
- Authenticate direct Render sockets with short-lived, single-use tickets.
- Authenticate the OAuth exchange server-to-server and bind sign-ins to verified provider account IDs.
- Allowlist returned user data and remove private message and authentication payloads from application logs.
- Reject deleted accounts during REST and socket authentication and disconnect their sockets after committed deletion.
- Require current conversation membership for REST message operations and realtime chat events.
- Validate reply targets against the parent conversation and hide legacy cross-conversation reply references.
- Apply bidirectional message blocking to REST and socket sends and restrict realtime delivery to current members.

## [Version] - YYYY-MM-DD

### Added
- New features.

### Changed
- Changes to existing functionality.

### Fixed
- Bug fixes.

### Removed
- Removed functionality.

### Security
- Security improvements.
