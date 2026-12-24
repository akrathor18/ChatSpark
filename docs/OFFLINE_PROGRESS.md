# Offline implementation progress

| Phase | Status |
| --- | --- |
| Phase 2D.3–2D.4 | Accepted. Authoritative recovery and delivery readiness are in `bb686b1`. |
| Phase 3 | Implemented in `4d56e24`. Stable keyed sends, canonical confirmation and atomic summary writes. |
| Phase 4 | Implemented in `ee1ff6a`. Session-owned IndexedDB, version 1 metadata schema and partition cleanup. |
| Phase 5 | Implemented and verified locally. Encrypted read-only chat snapshots and interrupted cleanup. |
| Phase 6 | Future milestone. Durable message delivery with the existing idempotency key. |
| Phase 7 | Future milestone. Automatic synchronization. |

## Phase 5 scope

Phase 5 implements the approved [private cache policy](DECISIONS.md#local-browser-storage-and-offline-authorization-policy). The chat screen uses the existing history, conversation list and session verification endpoints to authorize a single explicitly saved encrypted snapshot and renders it separately from live chat. Reconnection discards it and reuses the existing authorization and history recovery flow. Offline reload fails closed because the ephemeral decryption key and verified document continuity do not survive reload.

The browser records an opaque purge marker before retiring a known transition. It retries marked cleanup after reload or a later session reconciliation. A marker alone cannot authorize deleting the current partition. Cleanup requires targeted durable denial or evidence that the browser has moved past that transition. One IndexedDB transaction clears the marked rows across the stores. Storage failure leaves the marker for another attempt without delaying logout.

Final verification passed for 74 client and 38 server Node tests, both production builds, standalone TypeScript, focused ESLint, the protected-shell integration, Chromium cross-tab and IndexedDB checks (8/8), Chromium history and snapshot checks (6/6), and `git diff --check`. Chromium verified opt-in, encrypted storage, the 24-hour cutoff, cross-tab invalidation, withdrawal reconciliation and concealment after session denial. Focused ESLint reported seven existing warnings and no errors.

## Unresolved production deployment blocker

**Populated-collection MongoDB index verification.** The real MongoDB 8.2 fixture passed empty-collection index installation, legacy inserts, concurrent duplicates and transactional rollback. The local Windows MongoDB process terminated with `0xC000001D` while building the index over existing legacy rows. Verify the explicit index build on a representative populated disposable replica set before production provisioning or enabling keyed sends in production. [Index rollout and fixture](DATABASE_SCHEMA.md#message-idempotency-index-rollout)
