# ChatSpark — Database Schema

## Source baseline

This document describes the Mongoose model definitions in `server/src/models/`. It is not a substitute for inspecting service queries, indexes created outside schemas, or existing production data before migrations.

## Models

### User (`server/src/models/user.model.ts`)

| Field | Type / behavior | Notes |
|---|---|---|
| `name` | String, required | Display name |
| `email` | String, required, unique | Account email |
| `username` | String, sparse + unique, lowercase, trimmed, 3–20 chars | Optional profile username |
| `normalizedUsername` | String, sparse + unique, lowercase, trimmed, indexed | Normalized lookup value |
| `previousUsernames` | String array, default `[]` | Historical usernames |
| `password` | String, conditionally required | Required when `provider === "local"`; hashed in pre-save hook using bcryptjs |
| `avatar`, `avatarId` | Optional strings | Avatar URL/provider identifier |
| `provider` | `local \| google \| github`, default `local` | Authentication provider |
| `isOnline` | Boolean, default false | Persisted presence flag |
| `lastSeen` | Optional Date | Updated on last socket disconnect in current socket handler |
| `resetPasswordToken` | Optional string | Stored reset-token hash in auth service |
| `resetPasswordExpires` | Optional Date | Reset expiry |
| `notificationSettings` | Nested booleans, default true | `notifications`, `emailNotifications` |
| `privacySettings` | Nested booleans, default true | `showOnlineStatus`, `readReceipts` |
| `bio` | String, default empty, max 200 | Profile bio |
| `blockedUsers` | ObjectId array referencing User | Block list |
| timestamps | `createdAt`, `updatedAt` | Mongoose timestamps |

The schema defines `comparePassword()` and a pre-save password hashing hook.

### Conversation (`server/src/models/conversations.model.ts`)

| Field | Type / behavior | Notes |
|---|---|---|
| `type` | `direct \| group`, required | Conversation type |
| `name` | String | Optional group/display name |
| `createdBy` | ObjectId referencing User | Creator |
| `lastMessageId` | ObjectId referencing Message | Last message pointer |
| `lastMessage` | String | Service stores JSON-encoded encrypted preview text here |
| `lastMessageAt` | Date | Last message timestamp |
| `deletedFor` | Array of `{ user, deletedAt }` | Per-user soft deletion metadata; subdocument `_id` disabled |
| timestamps | `createdAt`, `updatedAt` | Mongoose timestamps |

Model is registered as `conversation` in the supplied source.

### OAuth account binding

User documents may carry a `providerAccountId` string. The `unique_oauth_provider_account` index is a unique compound index on `provider` and `providerAccountId`, with a partial filter that includes string provider IDs. Credentials users and legacy OAuth users without a binding are outside the index. The provider account ID is internal and excluded from account and participant responses.

### Socket tickets

The short-lived socket ticket collection stores an account ID, frontend origin, expiry and a unique ticket hash. A TTL index removes expired records. Redemption checks the redemption deadline and the separate verified `sessionExpiresAt` deadline before deleting a matching record atomically. Old tickets without the session deadline fail closed.

### ConversationMember (`server/src/models/conversationMembers.model.ts`)

| Field | Type / behavior | Notes |
|---|---|---|
| `conversationId` | ObjectId referencing Conversation, required | Membership relation |
| `userId` | ObjectId referencing User, required | Member |
| `role` | `admin \| member`, default `member` | Role field exists in schema |
| `joinedAt` | Date, default now | Membership creation time |
| `lastReadAt` | Date, default now | Last-read timestamp |

No compound unique index is declared in this schema file. Do not assume one exists without checking database/index configuration.

### Message (`server/src/models/message.model.ts`)

| Field | Type / behavior | Notes |
|---|---|---|
| `conversationId` | ObjectId referencing Conversation, required, indexed | Parent conversation |
| `clientMessageId` | Optional lowercase UUID v4 | Stable sender-scoped operation ID |
| `submissionFingerprint` | Optional internal HMAC string, excluded from ordinary selection | Compares original submitted content after edits and is cleared on withdrawal |
| `senderId` | ObjectId referencing User, required | Sender |
| `content` | Required encrypted subdocument | `cipherText`, `iv`, `authTag`, optional/defaulted `keyVersion` |
| `status` | `sent \| delivered \| read`, default `sent` | Delivery/read status |
| `replyTo` | Optional ObjectId referencing Message, default null | Reply target |
| `isUnsent` | Boolean, default false | Unsend marker |
| `isEdited` | Boolean, default false | Edit marker |
| `editedAt` | Date, default null | Edit time |
| `deletedFor` | ObjectId array referencing User | Per-user deletion list |
| timestamps | `createdAt`, `updatedAt` | Mongoose timestamps |

The encrypted content subdocument has `_id: false`.

## Relationships

- A `Conversation` has many `ConversationMember` records.
- A `Conversation` has many `Message` records.
- A `Message` belongs to a `Conversation` and a sender `User`.
- A `Message` may reference another `Message` through `replyTo`.
- `Conversation.lastMessageId` points to a `Message`.
- `Conversation.deletedFor` stores per-user conversation deletion metadata.
- `Message.deletedFor` stores user IDs for per-user message deletion.
- `User.blockedUsers` stores IDs of other users.

## Important implementation observations

- Message bodies are encrypted by `server/src/services/message.service.ts` before `Message.create()`.
- Conversation last-message previews are encrypted using `encryptToJson()`.
- Message history and info check membership and hide messages deleted for the caller. Reply targets must belong to the parent conversation. Existing cross-conversation reply links are hidden during serialization and left intact in storage.

### Message history index provisioning

The history index is independent of the required send idempotency index described below.

Message history sorts by `createdAt: -1, _id: -1` within a conversation. Preserve the existing `conversationId` and standard `_id` indexes. The recommended supporting index is `{ conversationId: 1, createdAt: -1, _id: -1 }`. It is provisioned explicitly and is absent from automatic schema index creation.

Use an isolated, disposable MongoDB server and a dedicated fixture database. Verify the connected host and fixture database name before running any write. Seed several conversations with dense timestamp ties and a mix of deleted-for-me rows. Compare unhinted first-page and compound-boundary queries before and after this fixture-only index build.

```javascript
const fixture = db.getSiblingDB("chatspark_pagination_fixture")
fixture.messages.getIndexes()
fixture.messages.createIndex(
  { conversationId: 1, createdAt: -1, _id: -1 },
  { name: "conversation_createdAt_id_desc" }
)
fixture.messages.getIndexes()
```

For the first page and boundary cases, run `.find(filter).sort({ createdAt: -1, _id: -1 }).limit(pageSize + 1).explain("executionStats")`. Record winning stages, blocking sort behavior, `totalKeysExamined`, `totalDocsExamined`, and `nReturned`. Compare fixtures with and without excluded rows for the viewer. The visibility filter can require document fetches beyond the returned page size. The compound index adds storage and write cost. Production provisioning requires separate authorization.

### Message idempotency index rollout

Keyed sends require a transaction-capable MongoDB replica set or a compatible sharded deployment. The `messages` collection must support this unique index. On a sharded collection, confirm the index satisfies MongoDB's shard-key prefix requirements. The Mongoose declaration skips automatic creation of this index. The send service validates the index definition on an unverified Mongoose database handle and caches successful validation for that handle. Keyed lookups hint the index by name. A missing or incompatible index fails the initial metadata validation. A warmed handle can accept a same-name replacement that weakens uniqueness. See the [Phase 4 lifecycle finding](PERFORMANCE_PROGRESS.md#phase-4--message-delivery-performance).

On an isolated disposable database, verify the target host and database and check that no two string keys share a sender. Explicitly create and inspect the following index. Legacy rows with absent keys need no backfill. Keep the index in place while any running server accepts keyed traffic. Provision and verify it on each target before rolling out the new servers and then the new clients. Coordinate production provisioning separately.

```js
db.messages.createIndex(
  { senderId: 1, clientMessageId: 1 },
  {
    name: "unique_message_sender_client_id",
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: "string" } },
  },
)
db.messages.getIndexes()
```

For keyed sends, the message, latest-message pointer, encrypted conversation preview and chat restoration update share a MongoDB transaction with majority write concern. Any pre-commit summary failure rolls back the inserted message. When a concurrent insert loses the unique-index race, the service reauthorizes and reads the winning row. An ambiguous response can be retried explicitly with the same UUID and original payload. Repeats do not update the summary or restore a conversation again. Unkeyed older clients retain their compatibility path and do not get the transaction or idempotency guarantees.

The optional real MongoDB fixture starts its own single-node replica set on a temporary loopback port and uses a dedicated temporary data directory. From `server/`, run `npm run build`, set `CHATSPARK_TEST_MONGOD` to an installed local `mongod` executable, then run `node test/message-idempotency.integration.mjs`. It exercises explicit index provisioning, concurrent keyed sends, conflicts, legacy inserts after provisioning, and rollback of a forced summary failure. Set `CHATSPARK_TEST_MONGO_PREFILL=1` to repeat the test with legacy rows present before the index build.

The empty-collection rollout fixture passed on local MongoDB 8.2. The original Windows populated run crashed with `0xC000001D`. A new populated fixture passed on a disposable Linux MongoDB 8.0.40 replica set, preserving legacy messages and the conversation summary while enforcing sender-scoped uniqueness. See the [production rollout runbook](OFFLINE_PRODUCTION_ROLLOUT.md) for target preflight and verification.

### Browser metadata schema

Database `chatspark-offline`, version 1. All stores use `[accountId, transitionId, id]` as the primary key and have an account index and an `[accountId, transitionId]` partition index. `transitionId` is the browser-generated eligibility reference. Credentials and authentication tokens never enter the database.

| Store | Record fields in addition to the partition |
| --- | --- |
| `conversations` | MongoDB conversation ID and update timestamp |
| `messages` | MongoDB message ID, conversation ID and creation timestamp |
| `outbox` | UUID operation ID, conversation ID, queue timestamp and reserved `send-message` kind |

The native version-change transaction installs the stores atomically on first open. Version 1 stores contain bounded metadata. Version 2 preserves them and adds `snapshots`, with the same partition key and indexes. The `latest` row contains a snapshot UUID, AES-GCM IV and ciphertext. Version 3 preserves both schemas and extends `outbox` rows with credential issuance, queued/sending/sent/failed state, attempts, retry time, key expiry, optional sealed AES-GCM ciphertext/IV and a bounded failure reason. Outbox writes use strict transaction durability. Conversation and message stores remain metadata-only. See the [local storage policy](DECISIONS.md#local-browser-storage-and-offline-authorization-policy).

The server `OutboxSession` collection keys each scope by credential `jti` issuance and stores account ID, transition ID, credential expiration, retirement flag and a delivery counter. It stores no outbox key. The TTL index removes rows after `expiresAt`; key recovery and replay also check expiration directly, so delayed TTL cleanup cannot extend access. Provision the model's `expiresAt_1` TTL index before production use. The dedicated stable `OUTBOX_KEY_SECRET` remains server-only and derives a distinct key via HKDF for each scope. Configure and back up the secret before use. Secret loss/rotation makes pending ciphertext unrecoverable. Online logout retires the row before cookie clearing. Provision both indexes only through the approved [production database rollout](OFFLINE_PRODUCTION_ROLLOUT.md).
- Unsend clears encrypted content fields and sets `isUnsent`.
- Editing is restricted in the service to the original sender and a 15-minute window.
- Conversation membership is checked before a socket joins a conversation room.

## Before schema changes

1. Search all reads/writes/populates for the field being changed.
2. Inspect indexes and query patterns, including production index state if available.
3. Decide how existing documents will be migrated or handled.
4. Check whether REST and Socket.IO payloads expose the field.
5. Preserve authorization and per-user deletion semantics.
6. Do not store offline queue metadata in these server models unless the product design explicitly requires server persistence.
