# Offline support production rollout

Production changes require explicit approval. Record the approved release revision, rollback deployment IDs, MongoDB topology and version, backup or point-in-time restore readiness, and the operator responsible for each step. Phase 7 is in the working tree at preparation time. Verify the release revision includes it before deploying.

## Configuration

The repository has separate package manifests and lockfiles under `server/` and `client/`, with no checked-in Render Blueprint or Vercel project configuration. Confirm service names, roots, production branch, auto-deploy settings, and effective environment settings in the dashboards. Coordinate auto-deploys so they cannot bypass the database → Render → Vercel order.

| Target | Repository contract |
| --- | --- |
| Render | Root `server/`, build `npm ci && npm run build`, start `npm start`. Express listens on port 5000 and serves `/api/health`. Keep `MONGO_URI`, `JWT_SECRET`, `MESSAGE_ENCRYPTION_KEY`, `CLIENT_URL`, `API_PROXY_SECRET`, `OAUTH_EXCHANGE_SECRET`, and existing Cloudinary and Brevo settings. Add `OUTBOX_KEY_SECRET`. |
| Vercel | Root `client/`, Next.js preset, build `npm run build`. Keep `AUTH_BACKEND_URL` at the Render HTTPS API base ending in `/api`, and `NEXT_PUBLIC_SOCKET_URL` at the Render HTTPS origin. Keep `NEXTAUTH_URL`, `NEXTAUTH_SECRET`, the matching gateway and exchange secrets, OAuth provider settings, and system environment variables. No new Vercel variable is required. |
| MongoDB | The Render connection explicitly selects `chatspark`. Confirm a transaction-capable topology and that the unique partial index is supported on the target collection. If sharded, verify the shard key and unique-index compatibility before proceeding. |

Use the approved secret manager to generate and back up 32 random bytes encoded as exactly 64 hex characters. The equivalent generator is `openssl rand -hex 32`. Route its output directly to an approved secret capture workflow. Keep the value out of console transcripts, command-line arguments, Git, Vercel, and MongoDB. Use the same value across Render instances and deployment revisions. On approval, save it as a Render service environment variable using **Save only** to stage it for the scheduled deploy. Retain the original value during rollback or recovery. Rotating or losing it can make previously queued ciphertext unreadable. [Render environment settings](https://render.com/docs/configure-environment-variables)

## Disposable verification

Passed on a network-isolated Linux MongoDB 8.0.40 single-node replica set. This clears the earlier Windows populated-build failure as a functional blocker. Production version, topology, collection shape, duplicate preflight and build capacity still require confirmation against the target.

The focused fixture builds the partial index over existing synthetic messages, verifies existing documents and the conversation summary remain identical, checks sender-scoped uniqueness and a legacy insert, and waits for TTL to remove an expired scope while preserving an active scope. Run from repository root in PowerShell. Use a unique container name and the supported MongoDB image closest to the production version.

```powershell
$fixture = 'chatspark-rollout-fixture'
docker run --rm -d --name $fixture --network none mongo:8.0 --replSet chatspark_rollout_fixture --setParameter ttlMonitorSleepSecs=1
docker exec $fixture mongosh --quiet --eval 'db.adminCommand({ping:1})'
docker exec $fixture mongosh --quiet --eval "rs.initiate({_id:'chatspark_rollout_fixture',members:[{_id:0,host:'localhost:27017'}]})"
docker cp server/test/offline-rollout.mongosh.js "${fixture}:/tmp/offline-rollout.js"
docker exec $fixture mongosh 'mongodb://localhost:27017/chatspark_rollout_fixture?replicaSet=chatspark_rollout_fixture' --quiet --file /tmp/offline-rollout.js
docker stop $fixture
```

Repeat the ping until it returns `ok: 1` before initializing the replica set. Stop at other failing commands and clean up the fixture container if it was created successfully. The one-second TTL monitor interval is for the fixture only.

## Approved production execution

1. Connect with an authorized migration account through the approved credential workflow. Confirm the deployment identity, database name, server version and topology. Verify backup readiness and review index-build capacity. Record existing index definitions. Run the preflight below. Resolve any duplicate on the partial index key or conflicting index definition through a separately reviewed decision.
2. Create both indexes in MongoDB and verify the resulting definitions. Monitor index build resource use, replication lag and application latency. Legacy messages without a string `clientMessageId` are outside the partial index. This rollout runs no backfill or updates on messages or conversations. The TTL monitor only deletes expired rows from `outboxsessions`. Review any existing outbox rows for expected expiry before adding TTL.
3. Deploy the approved revision to Render with the staged secret. Verify every backend instance is on the intended revision. Check `GET /api/health`, database connectivity in service logs, and an authenticated read using an approved test account. Health alone does not prove database connectivity.
4. Deploy and promote the matching Vercel revision after Render verification. Check the production domain and exercise the smoke checks below.

```javascript
// mongosh, after confirming the cluster identity and authorization.
const target = db.getSiblingDB("chatspark");
assert(target.getCollectionNames().includes("messages"), "Expected existing messages");
printjson(target.hello());
print(target.version());
printjson(target.messages.getIndexes());
if (target.getCollectionNames().includes("outboxsessions")) {
    printjson(target.outboxsessions.getIndexes());
    print(target.outboxsessions.countDocuments({ expiresAt: { $lte: new Date() } }));
}
const duplicate = target.messages.aggregate([
    { $match: { clientMessageId: { $type: "string" } } },
    { $group: { _id: { senderId: "$senderId", clientMessageId: "$clientMessageId" }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
], { allowDiskUse: true }).hasNext();
assert(!duplicate, "Duplicate sender/client key found. Stop rollout.");
```

After the preflight passes, run the migration in the same shell and confirm the output. Compare full key order and options. Stop if an existing index conflicts.

```javascript
target.messages.createIndex(
    { senderId: 1, clientMessageId: 1 },
    { name: "unique_message_sender_client_id", unique: true,
        partialFilterExpression: { clientMessageId: { $type: "string" } } }
);
target.outboxsessions.createIndex(
    { expiresAt: 1 },
    { name: "expiresAt_1", expireAfterSeconds: 0 }
);
printjson(target.messages.getIndexes());
printjson(target.outboxsessions.getIndexes());
```

[MongoDB index build and commit quorum](https://www.mongodb.com/docs/manual/reference/command/createindexes/) · [MongoDB TTL behavior](https://www.mongodb.com/docs/manual/core/index-ttl/)

## Smoke checks and rollback

- Use approved test accounts and a designated test conversation. Read a pre-existing conversation and legacy message, then verify new online send, receipt and reconnect. Queue a test message offline, reconnect, and verify a single canonical message and a single expected conversation update. Check Render and Vercel for unexpected authorization failures, `MESSAGE_INDEX_UNAVAILABLE`, or outbox key provisioning errors. Never record key response bodies.
- Stop promotion if any gate fails. If Vercel was promoted, restore the previous Vercel production deployment first, then restore the previous Render deployment as needed. Active tabs can retain the newer client bundle. Where feasible, keep the compatible backend running while those tabs reload and pending queues drain. If Render must roll back immediately, expect queued delivery to pause until the compatible backend and original secret return. Verify health, authenticated reads and ordinary sends after rollback. [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)
- Leave both additive indexes and the secret in place for normal application rollback. Never drop the message index while a backend can accept keyed sends. Index removal requires a separate approved database action after keyed traffic is fenced. Stop and escalate if the database itself shows unexpected changes. Restoring a backup over a live database can erase newer writes and requires a separate recovery decision.
