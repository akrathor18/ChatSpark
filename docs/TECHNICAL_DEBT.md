# ChatSpark technical debt

Defer improvements outside the approved milestone. Record demonstrated issues and known limitations separately from speculative risks. Critical blockers and focused privacy regressions follow AGENTS.md.

- Existing lint warnings and generated `.next` lint noise are deferred; use focused lint for changed application files.
- Browser fixture timing can vary across local runs. Preserve all security and scroll assertions when improving fixture determinism.
- Registered-socket presence policy refresh currently occurs at registration/reconnect; existing connections may lag a privacy setting update. Preserve server-side REST filtering and documented propagation limits.
- Production verification gates (real MongoDB and query plans, OAuth callbacks, bfcache, deployed socket behavior, targeted credential invalidation and avatar upload) remain documented in MEMORY.md and deployment documents.
