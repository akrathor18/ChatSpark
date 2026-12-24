import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { OutboxSession } from "../dist/models/outboxSession.model.js";
import { provisionOutboxKey, requireOutboxSession, retireOutboxSession } from "../dist/services/outboxSession.service.js";

const identity = { accountId: "64b000000000000000000001", issuance: "issuance-a", transitionId: "transition-a", expiresAt: Date.now() + 60_000 };
let rows;

beforeEach(t => {
  process.env.OUTBOX_KEY_SECRET = "ab".repeat(32);
  rows = [];
  t.mock.method(OutboxSession, "findOneAndUpdate", (filter, update) => {
    let row = rows.find(item => item._id === filter._id && item.accountId === filter.accountId && item.transitionId === filter.transitionId);
    if (!row) { row = { _id: filter._id, accountId: filter.accountId, transitionId: filter.transitionId, ...update.$setOnInsert }; rows.push(row); }
    return { lean: async () => row };
  });
  t.mock.method(OutboxSession, "findOne", filter => ({ lean: async () => rows.find(item => item._id === filter._id) ?? null }));
  t.mock.method(OutboxSession, "exists", async filter => rows.some(item => item._id === filter._id && !item.retired && item.expiresAt > filter.expiresAt.$gt));
  t.mock.method(OutboxSession, "updateOne", async (filter, update) => {
    let row = rows.find(item => item._id === filter._id && item.accountId === filter.accountId && item.transitionId === filter.transitionId);
    if (!row && update.$setOnInsert) {
      row = { _id: filter._id, accountId: filter.accountId, transitionId: filter.transitionId, ...update.$setOnInsert, ...update.$set };
      rows.push(row);
    } else if (row && update.$set?.retired === true) {
      row.retired = true;
    } else if (row && filter.retired === false && !row.retired && row.expiresAt > filter.expiresAt.$gt) {
      row.sends = (row.sends ?? 0) + (update.$inc?.sends ?? 0);
    }
    const matches = Boolean(row && filter.retired === false && !row.retired && row.expiresAt > filter.expiresAt.$gt);
    return { matchedCount: matches ? 1 : 0 };
  });
});

test("outbox key is stable per account, transition and credential issuance", async () => {
  const first = await provisionOutboxKey(identity);
  const second = await provisionOutboxKey(identity);
  assert.deepEqual(first, second);
  assert.equal(Buffer.from(first.key, "base64").byteLength, 32);
  assert.notEqual(first.key, (await provisionOutboxKey({ ...identity, issuance: "issuance-b" })).key);
  assert.notEqual(first.key, (await provisionOutboxKey({ ...identity, transitionId: "transition-b" })).key);
});

test("retired and expired credential scopes cannot recover or use the outbox key", async () => {
  await provisionOutboxKey(identity);
  await retireOutboxSession(identity);
  await assert.rejects(provisionOutboxKey(identity), error => error.code === "OUTBOX_SESSION_UNAVAILABLE");
  await assert.rejects(requireOutboxSession(identity), error => error.code === "OUTBOX_SESSION_UNAVAILABLE");
  await assert.rejects(provisionOutboxKey({ ...identity, expiresAt: Date.now() - 1 }), error => error.code === "OUTBOX_SESSION_UNAVAILABLE");
});

test("transactional replay ownership is fenced against server-observed retirement", async () => {
  await provisionOutboxKey(identity);
  await requireOutboxSession(identity, {});
  await retireOutboxSession(identity);
  await assert.rejects(requireOutboxSession(identity, {}), error => error.code === "OUTBOX_SESSION_UNAVAILABLE");
});

test("outbox key provisioning fails closed without its dedicated server secret", async () => {
  delete process.env.OUTBOX_KEY_SECRET;
  await assert.rejects(provisionOutboxKey(identity), error => error.code === "OUTBOX_UNCONFIGURED");
});

