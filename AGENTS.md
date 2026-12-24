# ChatSpark — Agent Instructions

## Purpose

These instructions apply to work in this repository. Treat the checked-in source code as the source of truth. The documentation under `docs/` is a navigation aid and must be corrected when it disagrees with the implementation.

## Required workflow

1. Inspect the relevant existing components, hooks, stores, API services, backend routes/controllers/services/models, and socket handlers before proposing a change.
2. Summarize the current behavior and identify the exact files likely to change.
3. For non-trivial work, propose a short implementation plan and obtain approval for broad changes outside an already approved milestone. Proceed directly through approved phases and focused regressions without separate approval cycles.
4. Implement only the approved scope. Do not perform unrelated refactors, rename public APIs, or change database/API contracts without explaining the impact and obtaining approval.
5. Add focused regression coverage for newly fixed bugs and follow the risk-based testing policy below.
6. Report the exact results of the checks run and any broader checks deferred. If dependencies or environment variables are unavailable, say so.
7. Finish with a summary of changed files, design decisions, checks run, and known limitations.

## Architecture conventions

- Frontend: Next.js App Router, React, TypeScript, feature-oriented modules under `client/features/`.
- Backend: Express + TypeScript. Preserve the existing Route → Controller → Service → Model separation.
- Reuse existing API clients, feature services, Zustand stores, and Socket.IO integration where appropriate. Do not introduce parallel abstractions without a reason.
- Backend source uses ESM-style `.js` import specifiers in TypeScript files; follow the local convention.
- MongoDB persistence is implemented with Mongoose models in `server/src/models/`.
- Socket.IO connection authentication and event handlers live in `server/src/socket/`.

## Security and data handling

- Treat all client-supplied IDs, conversation IDs, message IDs, and payloads as untrusted. Verify authorization at the backend boundary; joining a socket room must not rely on client intent alone.
- Never expose secrets, tokens, password hashes, reset tokens, or encryption keys in logs, client bundles, documentation examples, or commits.
- Preserve the existing HTTP-only `token` cookie authentication flow unless a change is explicitly approved.
- Preserve privacy controls for online status, typing indicators, and read receipts.
- Message content is encrypted at rest by backend service code. Inspect the actual encryption helper and key configuration before changing message persistence or serialization.
- Do not assume the current encryption implementation is end-to-end encryption. The backend decrypts message content before returning/emitting it.
- Avoid caching private messages, user data, or authentication material in new storage layers without an explicit security design and approval.

### Private-data authorization, ownership and freshness

- Authorize every private-data response for the current authenticated viewer and applicable privacy settings. Apply equivalent policies across REST, Socket.IO, nested DTOs, conversation summaries and future persistent caches. Frontend filtering cannot enforce server-side privacy.
- Verify asynchronous operation ownership at the appropriate scope: session generation, account issuance, socket identity, connection epoch, conversation ID, message ID, selection revision and request identity. Guard success, failure and finally callbacks. Cancellation alone is insufficient.
- Preserve newer authoritative observations against stale responses and delayed events, including confirmed deletion, withdrawal, privacy restrictions and authorization changes. Use bounded observations and authoritative refreshes when ordering is ambiguous. REST responses and socket events do not share a total order.

## Database and API changes

- Inspect Mongoose schemas and all relevant service/controller call sites before changing a model.
- Consider existing documents and migration/backward-compatibility implications for schema changes.
- Keep controllers focused on HTTP request/response handling; put business logic in services.
- Maintain consistent authorization checks for both REST and Socket.IO operations.
- Do not assume a route or event exists because it appears in a README or design document; verify it in source.

## Offline support is not implemented in this repository snapshot

The supplied repository snapshot does not contain an IndexedDB persistence layer, offline message outbox/queue, service worker, or offline synchronization implementation. Treat offline support as future work unless the current working tree has since been changed. Before starting it:

1. Audit the current working tree again; do not rely solely on this statement if code has changed.
2. Produce a design and phased plan before implementation.
3. Treat the server/database as the authoritative source of truth.
4. Design account isolation, logout/account-switch cleanup, encryption-at-rest implications, quota handling, schema versioning, duplicate-send prevention, and conflict behavior before storing private data locally.
5. Do not assume `navigator.onLine` proves backend reachability.
6. Do not cache authenticated API responses or auth tokens in a service worker cache.
7. Separate app-shell caching from private chat-data persistence.
8. Treat send, edit, unsend, delete-for-me, read receipts, typing, presence, and attachments as distinct synchronization cases.

## Documentation guide

Read the relevant documents before changing the corresponding area:

- Product and feature context: `docs/PROJECT_OVERVIEW.md`
- Frontend/backend structure and request flow: `docs/ARCHITECTURE.md`
- Mongoose models: `docs/DATABASE_SCHEMA.md`
- Socket.IO events: `docs/SOCKET_EVENTS.md`
- Existing technical choices and verified caveats: `docs/DECISIONS.md`

If documentation is incomplete or stale, inspect source and report the discrepancy. Update documentation when an approved implementation changes behavior.

## Available commands

### Client (`client/`)

- `npm run dev`
- `npm run build`
- `npm run start`
- `npm run lint`

### Server (`server/`)

- `npm run dev`
- `npm run build`
- `npm run start`

The package manifests do not define a test script in this snapshot. Do not invent a test command. If tests are added, document the chosen framework and scripts.

## Risk-based testing policy

Keep development efficient while maintaining correctness, security, privacy, and data integrity.

### During development

- Run only tests directly related to the changed behavior and its affected dependencies.
- Add focused regression tests for newly fixed bugs.
- Run targeted ESLint checks on modified files where applicable.
- Run TypeScript checks when changes affect types or interfaces.
- Reserve complete test suites for full verification. Skip production builds after minor changes.
- Limit browser automation to affected browser-specific behavior and user flows, including the relevant fixtures during full verification.
- Documentation-only changes require no application tests.

### Full verification

Run comprehensive verification when:

- A major implementation phase is completed.
- Changes affect multiple interconnected systems.
- Shared infrastructure changes introduce broad regression risks.
- Preparing a production release.
- The project owner explicitly requests it.

The full project verification includes the complete client and server Node suites, both production builds, standalone TypeScript checks, the applicable Chromium fixtures, protected-shell integration, focused ESLint, and `git diff --check`. Follow the verification gates for the affected systems and preserve accepted security tests and assertions.

### Security-critical changes

Changes involving authentication, authorization, account isolation, private data, message delivery, encryption, or database integrity require targeted security and regression testing. Expand coverage when the actual risk warrants it. Existing security and privacy requirements continue to apply.

### Execution efficiency

- Avoid rerunning identical checks against unchanged code or repeating reviews of previously verified functionality.
- Record unrelated non-critical issues in `docs/TECHNICAL_DEBT.md` for future resolution. Avoid repeatedly investigating them during unrelated work.
- Prefer focused verification during incremental development.

### Reporting

Report which checks ran, their actual results, and which broader checks were deferred. Claim a check passed only when it ran successfully.

## Scope discipline

- Prioritize a functional, secure offline MVP. Reuse existing architecture, utilities, stores, services and test infrastructure. Prefer the smallest maintainable implementation that satisfies the approved scope; avoid general security audits and speculative redesigns during the milestone.
- **Critical blockers:** stop and report confirmed authorization bypasses, cross-account private-data exposure, credential exposure, data corruption or loss, and security defects requiring substantial architectural changes.
- **Focused regressions:** correct narrow, source-supported stale-response, optimistic rollback, request ownership, withdrawal invalidation and directly related functional defects, add regression coverage, and continue within the approved architecture. Do not continue past an unresolved privacy regression.
- **Technical debt:** record unrelated performance, organization, existing lint warnings, speculative risks without demonstrated failure and unrelated feature improvements in `docs/TECHNICAL_DEBT.md`; continue the milestone.
- Do not install dependencies unless necessary and approved for the task.
- Do not edit generated files or lockfiles unless dependency changes require it.
- Do not make deployment, environment, or production changes without explicit approval.
- Do not use README claims as proof of current implementation where source code can be inspected.


## Changelog Maintenance

- Update CHANGELOG.md after completing a notable change.
- Add new entries under the [Unreleased] section.
- Categorize changes appropriately:
  - Added
  - Changed
  - Deprecated
  - Removed
  - Fixed
  - Security
- Keep entries concise and meaningful.
- Do not document unfinished or planned features
  as completed.
- Do not modify historical changelog entries
  without explicit approval.
- Do not create release versions automatically.
- Only document changes that were actually implemented.

## Project Memory Management

At the beginning of every development session:

1. Read AGENTS.md.
2. Read MEMORY.md to understand the current project state.
3. Read relevant documentation before making architectural or implementation decisions.
4. Verify memory information against the current source code when necessary.

After completing any significant implementation, bug fix, security improvement, or architectural change:

1. Update MEMORY.md with the latest verified project state.
2. Update implementation progress and testing status.
3. Record newly discovered issues, limitations, and deployment blockers.
4. Record pending decisions and the next recommended action.
5. Remove outdated information that no longer reflects the codebase.

MEMORY.md must remain concise, accurate, and relevant.

Never store passwords, JWTs, API keys, environment variable values, private user data, or other sensitive credentials in MEMORY.md.

Do not mark a feature as tested, completed, committed, or deployed unless that status has been verified.

MEMORY.md provides working context. It does not replace source code, architectural documentation, CHANGELOG.md, or explicit user instructions.

If MEMORY.md conflicts with the current source code, investigate the discrepancy before proceeding.


## Implementation Simplicity Policy

Use Ponytail principles to reduce unnecessary complexity and development overhead.

- Prefer the smallest complete and maintainable implementation.
- Reuse existing utilities, services, stores, and infrastructure.
- Prefer native platform capabilities over additional dependencies.
- Avoid speculative abstractions and unrelated refactoring.
- Follow the project's risk-based testing policy.
- Do not introduce features outside the requested scope.
- Prioritize readable code over minimizing line count.
- Never omit required functionality merely to reduce implementation effort.

Existing project requirements for security, authorization, privacy, account isolation, data integrity, and offline synchronization take precedence over Ponytail optimization preferences.

Do not replace or weaken existing architectural decisions without explicit approval.
