# ChatSpark — Socket.IO Events

## Source of truth

Event names are currently written inline in `server/src/socket/handlers.ts` and `client/features/chat/hooks/useChatSocket.ts`. The supplied `server/src/socket/events.ts` file is empty. This document records event names and behavior visible in those files; it is not a generated or runtime-validated protocol schema.

## Connection and rooms

- The Socket.IO server is created in `server/src/index.ts`.
- `server/src/socket/index.ts` consumes a single-use connection ticket before registering handlers. The client requests a fresh ticket through the authenticated same-origin gateway and sends it in the Socket.IO auth payload.
- The server checks account existence during the handshake and after joining the server-managed deletion room. Account deletion disconnects that account's sockets after the transaction commits.
- After connection, the client emits `register_user` and `get_online_users`.
- `register_user` joins the personal room `user_<userId>`.
- `join_conversation` checks current membership in an existing conversation before joining the room named by the stored conversation ID.

A socket belongs to a single client session generation. Its authentication ticket expires for redemption after at most 30 seconds. The separate original session deadline controls how long a redeemed connection remains authenticated. The server emits `session_expired` and disconnects the socket at that deadline. Each fresh connection still obtains a fresh ticket.

## Events

| Event | Direction | Observed behavior / payload |
|---|---|---|
| `register_user` | Client → Server | No payload shown. Registers the authenticated socket in `user_<userId>`, loads privacy settings, and tracks socket presence. |
| `get_online_users` | Client → Server | No payload shown. Requests currently visible online user IDs. |
| `online_users` | Server → Client | Array of user IDs; empty when caller's online-status privacy setting is off. |
| `join_conversation` | Client → Server | Conversation ID string. Server validates the ID and checks membership in the existing conversation before joining. |
| `join_conversation_failed` | Server → Client | { conversationId, error }, with the same Unauthorized error for malformed, missing, or inaccessible conversations. |
| `set_active_conversation` | Client → Server | Replaces the active room after registration and authorization. Acknowledges the current intent and send policy. |
| `send_message` | Client → Server | `{ conversationId, content, clientMessageId?, tempId?, replyTo? }`. The UUID identifies one logical submission for the authenticated sender. New clients send it on every message. |
| `receive_message` | Server → Client | One live delivery per eligible socket after creation. Keyed messages carry the UUID only for the sender's account and the temporary ID only to the initiating socket. |
| `message_confirmed` | Server → Client | An authorized identical retry receives the current canonical DTO and supplied temporary ID only on the requesting socket. This confirmation does not cause recipient delivery, unread increments, notifications or chat restoration. |
| `message_failed` | Server → Client | `{ tempId, error, code }`. `MESSAGE_INDEX_UNAVAILABLE` indicates a missing or incompatible submission index. `MESSAGE_ID_CONFLICT` and `MESSAGE_REJECTED` are definite rejections. `MESSAGE_CONFIRMATION_UNAVAILABLE` and `MESSAGE_DELIVERY_UNKNOWN` trigger canonical history reconciliation before resending. |
| `message_blocked` | Server → Client | `{ conversationId, tempId }` when block status prevents sending. |
| `unsend_message` | Client → Server | { conversationId, messageId }. Requires current membership and sender ownership. The supplied conversation ID must match the stored message parent. |
| `unsend_failed` | Server → Client | `{ messageId, error }` on ownership/processing failure. |
| `message_unsent` | Server → Client | { conversationId, messageId }. Routed using the stored message parent and current members. |
| `mark_read` | Client → Server | { conversationId }. Requires current membership and preserves the reader and sender read-receipt settings. |
| `messages_read` | Server → Client | `{ conversationId, readerId, messageIds }`; sent to relevant senders and back to reader for device synchronization. |
| `typing` | Client → Server and Server → Client | { conversationId } from the client. The server emits { conversationId, userId } to current members who allow online status, provided the authenticated sender also allows it. |
| `stop_typing` | Client → Server and Server → Client | Same authorization, recipient privacy rules, and payloads as typing. |
| `user_online` | Server → Client | `{ userId }` when a user's first tracked socket connects, subject to privacy settings. |
| `user_offline` | Server → Client | `{ userId, lastSeen }` when the last tracked socket disconnects, subject to privacy settings. |
| `chatRestored` | Server → Client | `{ conversationId }` after sending a message restores a conversation soft-deleted by one or more users. |
| `rate_limited` | Server → Client | `{ event, retryAfter }`; `send_message` also includes `tempId`. |

Each `messages_read` notification can update matching message rows once. Duplicate and unloaded IDs leave the visible state alone. The REST read marker updates the member's `lastReadAt` and drives the sidebar unread count.

## Client listeners in `useChatSocket`

The client hook listens for:

- `connect`, `disconnect`
- `receive_message`, `message_confirmed`, `message_failed`, `message_blocked`
- `messages_read`, `message_unsent`, `message_edited`
- `user_online`, `user_offline`, `online_users`
- `typing`, `stop_typing`
- `chatRestored`
- `user_blocked`, `user_unblocked`

`message_edited` is emitted by the REST message controller after a successful edit. `user_blocked` and `user_unblocked` are emitted by the REST user controller.

## Security and correctness requirements

- Never trust a user ID supplied in a socket payload; use the authenticated `socket.data.userId`.
- Validate conversation membership before joining rooms and before any event that reads or mutates conversation data.
- Preserve block checks, privacy reciprocity, and rate limiting.
- Preserve multi-socket presence behavior: a user is only treated as offline after their final socket disconnects.
- Presence registration uses the same explicit opt-in check as conversation and public profile serialization. Missing policy data is treated as hidden. Authenticated presence requires both the source and recipient to opt in; snapshot and broadcast checks continue to use the existing process-local registration state. The current privacy-setting update writes the database and updates the caller's profile, while registered socket policy refresh occurs at registration/reconnect. Previously delivered presence cannot be recalled, and propagation to already-connected sockets can lag a settings change.
- When changing `send_message`, preserve optimistic `tempId` reconciliation and ensure failure paths are communicated to the sender.
- Keep event payload changes synchronized across server handlers and client listeners/call sites.

## Authorization and delivery

Malformed or unauthorized read and typing requests are ignored. Existing failure events report join, send, and unsend denials without exposing conversation or message existence. Socket membership is verified for each sensitive request. Conversation broadcasts also filter the candidate sockets by database membership, so a socket left in a room after revocation does not receive subsequent events once that revocation is visible to the membership query.

Membership checks and the subsequent writes or broadcasts are separate operations. A revocation concurrent with an in-flight operation can race with its membership snapshot.

When a cooperating tab observes local termination it disposes its own socket. Normal logout does not revoke issued JWTs or unredeemed tickets. A copied ticket may be redeemed within its remaining 30-second maximum window and that socket may survive until the original credential expires. Targeted invalidation requires a separate pre-production decision.

### Phase 2D.1 reconnect

A namespace attempt has a ten-second deadline after ticket issuance. The server exposes coarse handshake codes `TICKET_REJECTED` and `TEMPORARILY_UNAVAILABLE`. HTTP session verification remains authoritative. Three consecutive ticket rejections stop automatic attempts for the owner. Transport upgrades keep the same namespace connection and consume no additional ticket.

On each connection the client waits for acknowledged personal registration, establishes a presence snapshot and uses `set_active_conversation` to replace the active conversation room. The selection accepts `{ conversationId: string | null }` and acknowledges `{ ok: true, conversationId, canSend }` for the current intent. The client then refreshes authorized chat state before enabling delivery. Send, unsend, read, selection, registration and presence events are guarded and never replayed from the namespace buffer. Typing and stop-typing use volatile delivery. A pending send without confirmation is marked delivery unknown at disconnect or after 15 seconds.

### Viewer-specific message payloads

For `receive_message` and `message_edited`, trusted socket account IDs determine parent and reply visibility. The handler groups eligible sockets by reply visibility and whether each socket may see sender-only identifiers. The initiating eligible socket can receive confirmation after switching rooms. Multiple sockets are deduplicated by socket ID. A duplicate confirmation requires a live authenticated socket, a current account, membership, current block policy and visible parent message. Reply previews are filtered independently. Socket sends reread current message and membership data for new deliveries. Database reads and packet emission remain separate. Deletion or revocation after the last visibility read can race with a packet already in flight. Delete for me emits no peer notification.

### Confirmed withdrawal on the client

A current-generation `message_unsent` targets the canonical conversation and message IDs. The message store keeps the original and reply relationships, clears the withdrawn text, and marks quoted previews unsent. Receipt of the event invalidates matching reply and edit selections even when the conversation is no longer selected, and suppresses the affected message-info view. The composer derives its reply preview from the current visible message. Sending the unsend request alone does not establish withdrawal. Confirmed Delete for me clears previews and matching selections for the requesting viewer without a peer broadcast.

## Offline outbox delivery

Queued sends are replayed over authenticated `POST /messages/outbox`, not as a new Socket.IO command. The request uses the same message payload plus the original stable `clientMessageId`, and requires the verified account/issuance headers and exact `X-ChatSpark-Expected-Transition`. It returns `{ message, restoredChat }` with the recipient-specific canonical message DTO; first creation returns 201, a legitimate duplicate returns 200. Only first creation emits existing viewer-specific `receive_message` and applicable `chatRestored` events. No duplicate unread or summary side effect occurs. The browser confirms the matching canonical ID before marking an item sent. See [Phase 6 architecture](ARCHITECTURE.md#indexeddb-foundation) and [storage schema](DATABASE_SCHEMA.md#browser-metadata-schema) for lifecycle details.
