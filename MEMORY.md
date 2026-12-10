# ChatSpark project memory

## Phase 2C.3 — session lifecycle and account isolation

- The protected routes reuse the backend-verified account ID to activate an in-memory, document-scoped session. Private requests carry an expected-account header, and session termination aborts work, closes the session socket, and resets private stores.
- A credential transition locks the interface before contacting the server. An ambiguous transition requires explicit verification. A failed network request does not confirm that the HttpOnly cookie was cleared.
- Socket tickets carry the verified JWT expiration separately from the 30-second redemption deadline. Existing tickets without the new field expire out through the existing TTL index.
- Keep cross-tab synchronization, offline logout, token revocation, and private persistence for their separately approved phases. The Phase 2C.2 avatar upload deployment limitation still applies.
