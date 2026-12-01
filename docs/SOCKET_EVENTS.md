# ChatSpark — Socket.IO Events

## Source of truth

Event names are currently written inline in `server/src/socket/handlers.ts` and `client/features/chat/hooks/useChatSocket.ts`. The supplied `server/src/socket/events.ts` file is empty. This document records event names and behavior visible in those files; it is not a generated or runtime-validated protocol schema.

## Connection and rooms

- The Socket.IO server is created in `server/src/index.ts`.
- `server/src/socket/index.ts` authenticates the handshake using the `token` cookie and JWT verification before registering handlers.
- After connection, the client emits `register_user` and `get_online_users`.
- `register_user` joins the personal room `user_<userId>`.
- `join_conversation` checks `ConversationMember` membership before joining the room named by the conversation ID.

## Events

| Event | Direction | Observed behavior / payload |
|---|---|---|
| `register_user` | Client → Server | No payload shown. Registers the authenticated socket in `user_<userId>`, loads privacy settings, and tracks socket presence. |
| `get_online_users` | Client → Server | No payload shown. Requests currently visible online user IDs. |
| `online_users` | Server → Client | Array of user IDs; empty when caller's online-status privacy setting is off. |
| `join_conversation` | Client → Server | Conversation ID string. Server checks membership before joining room. |
| `join_conversation_failed` | Server → Client | `{ conversationId, error }`, with `Unauthorized` on failed membership check. |
| `send_message` | Client → Server | `{ conversationId, content, tempId, replyTo? }`. Server checks rate limit/block status, persists message, and broadcasts it. |
| `receive_message` | Server → Client | Message object including `tempId`; content is decrypted before emit. Sent to conversation and other members' personal rooms. |
| `message_failed` | Server → Client | `{ tempId, error }` when persistence fails. |
| `message_blocked` | Server → Client | `{ conversationId, tempId }` when block status prevents sending. |
| `unsend_message` | Client → Server | `{ conversationId, messageId }`; server verifies sender ownership and marks message unsent. |
| `unsend_failed` | Server → Client | `{ messageId, error }` on ownership/processing failure. |
| `message_unsent` | Server → Client | `{ conversationId, messageId }`; emitted to members' personal rooms and conversation room. |
| `mark_read` | Client → Server | `{ conversationId }`; server applies read-receipt privacy reciprocity and updates eligible messages. |
| `messages_read` | Server → Client | `{ conversationId, readerId, messageIds }`; sent to relevant senders and back to reader for device synchronization. |
| `typing` | Client → Server and Server → Client | Client sends `{ conversationId }`; server emits `{ conversationId, userId }` to eligible online users. |
| `stop_typing` | Client → Server and Server → Client | Same payload shape as `typing`; privacy-gated. |
| `user_online` | Server → Client | `{ userId }` when a user's first tracked socket connects, subject to privacy settings. |
| `user_offline` | Server → Client | `{ userId, lastSeen }` when the last tracked socket disconnects, subject to privacy settings. |
| `chatRestored` | Server → Client | `{ conversationId }` after sending a message restores a conversation soft-deleted by one or more users. |
| `rate_limited` | Server → Client | `{ event, retryAfter }`; `send_message` also includes `tempId`. |

## Client listeners in `useChatSocket`

The client hook listens for:

- `connect`, `disconnect`
- `receive_message`, `message_failed`, `message_blocked`
- `messages_read`, `message_unsent`, `message_edited`
- `user_online`, `user_offline`, `online_users`
- `typing`, `stop_typing`
- `chatRestored`
- `user_blocked`, `user_unblocked`

`message_edited`, `user_blocked`, and `user_unblocked` are listened for in the client hook, but corresponding emits were not found in the inspected `server/src/socket/handlers.ts` file. Their server-side source may be elsewhere or may be absent in this snapshot; verify before depending on them.

## Security and correctness requirements

- Never trust a user ID supplied in a socket payload; use the authenticated `socket.data.userId`.
- Validate conversation membership before joining rooms and before any event that reads or mutates conversation data.
- Preserve block checks, privacy reciprocity, and rate limiting.
- Preserve multi-socket presence behavior: a user is only treated as offline after their final socket disconnects.
- When changing `send_message`, preserve optimistic `tempId` reconciliation and ensure failure paths are communicated to the sender.
- Keep event payload changes synchronized across server handlers and client listeners/call sites.
