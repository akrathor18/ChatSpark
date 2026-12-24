# Offline implementation progress

| Phase | Status |
| --- | --- |
| Phase 2D.3–2D.4 | Accepted. Authoritative recovery and delivery readiness are in `bb686b1`. |
| Phase 3 | Implemented in `4d56e24`. Stable keyed sends, canonical confirmation and atomic summary writes. |
| Phase 4 | Implemented in `ee1ff6a`. Session-owned IndexedDB, version 1 metadata schema and partition cleanup. |
| Phase 5 | In progress. Private chat caching and interrupted cleanup. |
| Phase 6 | Future milestone. Durable message delivery with the existing idempotency key. |
| Phase 7 | Future milestone. Automatic synchronization. |

## Phase 5 scope

The phase sequence follows the milestone instructions and the checked-in [local storage policy](DECISIONS.md#local-browser-storage-and-offline-authorization-policy). Phase 5 starts with interrupted cleanup, using the existing IndexedDB stores and session boundary. The application still retains chat content in memory. Private cache activation requires an approved retention and authorization policy and an explicit browser opt-in.

The browser records an opaque purge marker before retiring a known transition. It retries marked cleanup after reload or a later session reconciliation. A marker alone cannot authorize deleting the current partition. Cleanup requires targeted durable denial or evidence that the browser has moved past that transition. One IndexedDB transaction clears the marked rows across the stores. Storage failure leaves the marker for another attempt without delaying logout.

Verified locally with 74 client Node tests, eight Chromium session and IndexedDB assertions, the protected-shell integration, standalone TypeScript, focused ESLint, the production client build and `git diff --check`. The production build reported four existing warnings.

## Unresolved production deployment blocker

**Populated-collection MongoDB index verification.** The real MongoDB 8.2 fixture passed empty-collection index installation, legacy inserts, concurrent duplicates and transactional rollback. The local Windows MongoDB process terminated with `0xC000001D` while building the index over existing legacy rows. Verify the explicit index build on a representative populated disposable replica set before production provisioning or enabling keyed sends in production. [Index rollout and fixture](DATABASE_SCHEMA.md#message-idempotency-index-rollout)
