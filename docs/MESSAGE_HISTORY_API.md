# Message history pagination

Use `GET /api/gateway/messages/:conversationId` from the browser. The gateway forwards the query to Render’s authenticated `GET /api/messages/:conversationId`. Cursor syntax is checked behind the server gateway boundary before database access. Valid requests require verified account and issuance, current membership, and an existing conversation.

## Cursor mode

```http
GET /api/gateway/messages/:conversationId?pagination=cursor&limit=50
GET /api/gateway/messages/:conversationId?pagination=cursor&limit=50&beforeCreatedAt=2026-12-14T09%3A15%3A30.123Z&beforeId=675d4b69c592a64e1e35b001
```

The first request omits both boundary fields. Subsequent requests copy `nextCursor.createdAt` into `beforeCreatedAt` and `nextCursor.id` into `beforeId`. The timestamp must be canonical UTC with three fractional digits. The ID is 24 hexadecimal characters. Next cursors use lowercase IDs. The optional page size defaults to 20 and must be an integer from 1 to 50 in either mode.

The response has three fields. `messages` contains the existing message DTOs in oldest-first order, with IDs breaking timestamp ties. `nextCursor` is an object with `createdAt` and `id`, or `null`. `hasMore` is a boolean. It is false on empty and final pages, including a final page that exactly fills the requested size. A cursor remains usable when its boundary row is deleted.

| HTTP status | Code | Message |
| --- | --- | --- |
| 400 | `INVALID_MESSAGE_PAGINATION` | Invalid message history pagination mode |
| 400 | `INVALID_MESSAGE_LIMIT` | Message history limit must be an integer from 1 to 50 |
| 400 | `INVALID_MESSAGE_CURSOR` | Invalid message history cursor |

Input errors return `{ code, message }`. Reject partial, blank, duplicate, mixed, oversized, or malformed boundaries and compound fields without opt-in. Missing or inaccessible conversations retain the existing generic 404. The cursor is comparison input scoped to the authorized conversation.

## Compatibility and deployment

Deploy the compatible backend before the cursor-mode frontend. Legacy requests without `pagination` receive the bare array and may supply a single bounded ISO timestamp in `before`. The strict timestamp-only boundary can skip ties. The new frontend validates the envelope and shows a history error if an older backend responds with an array. Roll back the frontend before rolling back cursor support on the backend. Keep the legacy path until supported clients have moved and the rollback window has closed. Remove it in a separately reviewed change.

Coordinate approved index provisioning before production rollout. The application does not provision the compound index at startup. See [Database schema](DATABASE_SCHEMA.md).

Pagination traverses changing data in deterministic order. It supplies neither a transactionally consistent snapshot nor a historical mutation feed. Reply population retains the same-conversation restriction. Populated replies also require visibility for the authenticated viewer.

## Local browser verification

Use this fixture for changes that affect browser history behavior or related user flows, and when applicable during [full verification](../AGENTS.md#full-verification).

Build the client, set `CHROME_PATH` to an installed Chromium executable and set `CHATSPARK_HISTORY_BROWSER=1`. From `client/`, run `node test/browser-session.integration.mjs`. The history fixture uses the built client, browser virtualization, and a loopback socket. It supplies disposable session and history responses. It opens a fresh authenticated document for each of five runs at a fixed 764 × 472 viewport. Measurements wait for fonts, the committed older page and six consecutive unchanged animation-frame geometry samples. This allows the virtualizer's asynchronous measurement and compensation to settle before evaluating the same canonical anchor and the strict displacement below 8 px. The fixture also exercises live delivery, optimistic confirmation, withdrawal and composer state. It does not exercise production credentials or MongoDB.

## Browser-facing message fields

Message Info (`GET /api/gateway/messages/:messageId/info`) is a separate authorized read. The browser accepts a result only for the current dialog opening and matching canonical `_id` and `conversationId`. Closing, changing the conversation or message, confirmed withdrawal, removal from the visible history, or session termination invalidates the opening and aborts its request. Obsolete completions cannot publish content, errors or loading changes. Closing on an optimistic local Delete for me removal does not establish a server-confirmed withdrawal.

The message DTO returns `_id` and `conversationId` for identity, ordering and routing, `senderId` for attribution, and plaintext `content` for display. It returns `status` for persisted delivery/read state, `isEdited`, `editedAt` and `isUnsent` for mutation state, and `createdAt` and `updatedAt` for timing. Message info may populate the sender with ID, name and avatar. The optional socket confirmation correlation field is `tempId`.

A visible `replyTo` contains only `_id`, `senderId`, `content` and `isUnsent`. Missing, foreign and viewer-hidden targets yield `null`; visible unsent targets have empty content. A hidden parent is excluded from history and message info returns 404. Missing, foreign and viewer-hidden targets for a new reply receive the same rejection. Stored relationships and deletion lists remain internal. Both history envelopes and cursor boundaries are unchanged.
