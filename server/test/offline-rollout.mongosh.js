const assert = require("node:assert/strict");
const sameDocument = (actual, expected) => assert.strictEqual(EJSON.stringify(actual), EJSON.stringify(expected));
// Run inside the disposable replica set documented in OFFLINE_PRODUCTION_ROLLOUT.md.
assert.deepStrictEqual("chatspark_rollout_fixture", db.getName());
const hello = db.hello();
assert.deepStrictEqual("chatspark_rollout_fixture", hello.setName);
assert(hello.isWritablePrimary);
assert.deepStrictEqual(1, hello.hosts.length);
assert.deepStrictEqual(0, db.getCollectionNames().length, "Expected an empty fixture database");

const senderId = ObjectId();
const conversationId = ObjectId();
const messages = [
    { _id: ObjectId(), senderId, conversationId, content: "legacy fixture A" },
    { _id: ObjectId(), senderId, conversationId, content: "legacy fixture B" },
    { _id: ObjectId(), senderId, conversationId, clientMessageId: "seeded-key" },
];
const conversation = { _id: conversationId, lastMessageId: messages[1]._id };
db.messages.insertMany(messages);
db.conversations.insertOne(conversation);

db.messages.createIndex(
    { senderId: 1, clientMessageId: 1 },
    { name: "unique_message_sender_client_id", unique: true,
        partialFilterExpression: { clientMessageId: { $type: "string" } } }
);
const index = db.messages.getIndexes().find(item => item.name === "unique_message_sender_client_id");
sameDocument(index.key, { senderId: 1, clientMessageId: 1 });
assert.deepStrictEqual(true, index.unique);
sameDocument(index.partialFilterExpression, { clientMessageId: { $type: "string" } });
assert.deepStrictEqual(messages.length, db.messages.countDocuments());
for (const message of messages) sameDocument(db.messages.findOne({ _id: message._id }), message);
sameDocument(db.conversations.findOne({ _id: conversationId }), conversation);
let duplicateError;
try {
    db.messages.insertOne({ senderId, conversationId, clientMessageId: "seeded-key" });
} catch (error) {
    duplicateError = error;
}
assert.strictEqual(duplicateError?.code, 11000);
db.messages.insertOne({ senderId: ObjectId(), conversationId, clientMessageId: "seeded-key" });
db.messages.insertOne({ senderId, conversationId });

db.outboxsessions.insertMany([
    { _id: "expired", expiresAt: new Date(Date.now() - 60_000) },
    { _id: "active", expiresAt: new Date(Date.now() + 3_600_000) },
]);
db.outboxsessions.createIndex({ expiresAt: 1 }, { name: "expiresAt_1", expireAfterSeconds: 0 });
const ttl = db.outboxsessions.getIndexes().find(item => item.name === "expiresAt_1");
sameDocument(ttl.key, { expiresAt: 1 });
assert.deepStrictEqual(0, ttl.expireAfterSeconds);
const deadline = Date.now() + 120_000;
while (Date.now() < deadline && db.outboxsessions.findOne({ _id: "expired" })) sleep(1000);
assert.strictEqual(db.outboxsessions.findOne({ _id: "expired" }), null,
    "TTL monitor did not remove the expired scope");
assert.notStrictEqual(null, db.outboxsessions.findOne({ _id: "active" }));
assert.deepStrictEqual(messages.length + 2, db.messages.countDocuments());
sameDocument(db.conversations.findOne({ _id: conversationId }), conversation);
print("Populated message index, legacy data preservation, and outbox TTL passed on MongoDB " + db.version());
