import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { mongo, Types } from "mongoose";
import { Conversation } from "../dist/models/conversations.model.js";
import { ConversationMember } from "../dist/models/conversationMembers.model.js";
import { Message, messageSubmissionIndex } from "../dist/models/message.model.js";
import { User } from "../dist/models/user.model.js";
import { createMessage, deleteMessageForUser, editMessage, getConversationMessages, getMessageHistory, getMessageInfo, serializeForViewer, unsendMessage } from "../dist/services/message.service.js";
import { parseMessagePagination } from "../dist/services/messagePagination.js";
import { deleteChatForUserService, markAsReadService } from "../dist/services/conversation.service.js";
import { getUserConversationsController } from "../dist/controllers/conversation.controller.js";
import { registerHandlers } from "../dist/socket/handlers.js";
import { encrypt } from "../dist/utils/encryption.js";

const [alice, bob, outsider, chat, foreignChat, localMessage, foreignMessage, orphan] =
  Array.from({ length: 8 }, () => new Types.ObjectId());
const ids = { alice: String(alice), bob: String(bob), outsider: String(outsider), chat: String(chat) };
const messageId = String(localMessage);
let memberships, messages, users, conversations;
let listMetrics;
const stagedWrites = new WeakMap();

function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === "$and") return value.every(predicate => matches(row, predicate));
    if (key === "$or") return value.some(predicate => matches(row, predicate));
    const actual = key === "deletedFor.user" ? row.deletedFor?.map(entry => entry.user) : row[key];
    if (key === "deletedFor.user" && value?.$ne) return !actual?.some(id => String(id) === String(value.$ne));
    if (value?.$lt) return actual instanceof Date ? actual < value.$lt : String(actual) < String(value.$lt);
    if (value?.$gt) return actual > value.$gt;
    if (value instanceof Date) return actual.getTime() === value.getTime();
    if (value?.$in) return value.$in.some(id => String(id) === String(actual));
    if (value?.$nin) return !actual.some(id => value.$nin.some(excluded => String(excluded) === String(id)));
    if (value && "$ne" in Object(value)) return String(actual) !== String(value.$ne);
    return String(actual) === String(value);
  });
}

// Replace collection I/O only. Real Mongoose queries, casting, populate,
// document validation, authorization services, and socket handlers still run.
function fixture(t, model, rows) {
  const collection = model.collection;
  const find = filter => rows.filter(row => matches(row, filter)).map(row => ({ ...row }));
  const update = (filter, changes) => {
    const found = rows.filter(row => matches(row, filter));
    for (const row of found) {
      Object.assign(row, changes.$set);
      for (const key of Object.keys(changes.$unset ?? {})) delete row[key];
      for (const [key, value] of Object.entries(changes.$addToSet ?? {})) {
        if (!row[key].some(item => String(item) === String(value))) row[key].push(value);
      }
    }
    return found;
  };
  const record = (operation, count) => listMetrics?.push({ model: model.modelName, operation, count });
  t.mock.method(collection, "findOne", async filter => {
    const row = find(filter)[0] ?? null;
    record("findOne", Number(Boolean(row)));
    return row;
  });
  t.mock.method(collection, "find", (filter, options = {}) => ({ toArray: async () => {
    const found = find(filter);
    if (options.sort?.createdAt === -1) {
      assert.deepEqual(options.sort, { createdAt: -1, _id: -1 });
      found.sort((a, b) => b.createdAt - a.createdAt || String(b._id).localeCompare(String(a._id)));
    }
    if (options.sort?.updatedAt === -1) found.sort((a, b) => b.updatedAt - a.updatedAt);
    const page = found.slice(options.skip ?? 0, options.limit ? (options.skip ?? 0) + Math.abs(options.limit) : undefined);
    record("find", page.length);
    return page;
  } }));
  t.mock.method(collection, "insertOne", async (row, options) => {
    if (model === Message && row.clientMessageId && rows.some(existing =>
      String(existing.senderId) === String(row.senderId) && existing.clientMessageId === row.clientMessageId)) {
      throw new mongo.MongoServerError({ code: 11000, keyPattern: messageSubmissionIndex.key });
    }
    const staged = stagedWrites.get(options?.session);
    if (staged) staged.push(() => rows.push(row));
    else rows.push(row);
    return { acknowledged: true, insertedId: row._id };
  });
  t.mock.method(collection, "findOneAndUpdate", async (filter, changes, options) => {
    const previous = find(filter)[0] ?? null;
    const staged = stagedWrites.get(options?.session);
    if (staged) {
      staged.push(() => update(filter, changes));
      return previous;
    }
    const updated = update(filter, changes)[0] ?? null;
    return options?.returnDocument === "after" ? updated : previous;
  });
  t.mock.method(collection, "updateOne", async (filter, changes) => ({ modifiedCount: update(filter, changes).length }));
  t.mock.method(collection, "updateMany", async (filter, changes) => ({ modifiedCount: update(filter, changes).length }));
}

beforeEach(t => {
  listMetrics = undefined;
  process.env.MESSAGE_ENCRYPTION_KEY = "11".repeat(32);
  memberships = [[chat, alice], [chat, bob], [foreignChat, outsider], [orphan, alice]]
    .map(([conversationId, userId]) => ({ _id: new Types.ObjectId(), conversationId, userId }));
  conversations = [chat, foreignChat].map(_id => ({ _id, deletedFor: [] }));
  users = [alice, bob, outsider].map(_id => ({
    _id, name: String(_id), blockedUsers: [], privacySettings: { showOnlineStatus: true, readReceipts: true },
  }));
  messages = [
    { _id: localMessage, conversationId: chat, senderId: alice, replyTo: foreignMessage },
    { _id: foreignMessage, conversationId: foreignChat, senderId: outsider },
  ].map(row => ({
    content: encrypt("fixture message"), status: "sent", deletedFor: [], isUnsent: false, createdAt: new Date(), ...row,
  }));
  fixture(t, Conversation, conversations);
  fixture(t, ConversationMember, memberships);
  fixture(t, Message, messages);
  fixture(t, User, users);
});

function seedList(size) {
  conversations.length = memberships.length = messages.length = 0;
  const older = new Date("2025-01-01");
  const content = encrypt("synthetic list preview");
  for (let i = 0; i < size; i++) {
    const conversationId = new Types.ObjectId();
    const partner = new Types.ObjectId();
    const message = new Types.ObjectId();
    const updatedAt = new Date(Date.UTC(2026, 0, 1, 0, i));
    users.push({ _id: partner, name: "Synthetic peer", privacySettings: { showOnlineStatus: true }, lastSeen: older });
    conversations.push({ _id: conversationId, type: "direct", updatedAt, lastMessageAt: updatedAt, lastMessageId: message, deletedFor: [] });
    memberships.push({ conversationId, userId: alice, lastReadAt: older }, { conversationId, userId: partner });
    messages.push({ _id: message, conversationId, senderId: partner, createdAt: updatedAt, isUnsent: false, deletedFor: [], content });
  }
}

async function getList(page = 1) {
  let status, result;
  await getUserConversationsController({ user: { id: ids.alice }, query: { page: String(page) } }, {
    status(code) { status = code; return this; },
    json(body) { result = JSON.stringify(body); },
  });
  assert.equal(status, 200, result);
  return { bytes: Buffer.byteLength(result), body: JSON.parse(result) };
}

test("conversation list workload reports controller timings and collection results", async t => {
  t.mock.method(Message.collection, "countDocuments", async filter => {
    listMetrics?.push({ model: Message.modelName, operation: "count", count: 0 });
    return messages.filter(row => matches(row, filter)).length;
  });
  for (const size of [10, 50, 100, 500]) {
    seedList(size);
    await getList();
    const times = [];
    let result;
    for (let run = 0; run < 9; run++) {
      listMetrics = [];
      const start = performance.now();
      result = await getList();
      times.push(performance.now() - start);
    }
    const pageSize = Math.min(20, size);
    assert.deepEqual(result.body.data.map(row => row.conversationId), conversations.slice(-pageSize).reverse().map(row => String(row._id)));
    assert.ok(result.body.data.every(row => row.unreadCount === 1 && row.lastMessage === "synthetic list preview"));
    times.sort((a, b) => a - b);
    const rows = (model, operation) => listMetrics.filter(entry => entry.model === model.modelName && entry.operation === operation)
      .map(entry => entry.count);
    assert.deepEqual(rows(ConversationMember, "find"), [size, pageSize]);
    assert.deepEqual(rows(User, "find"), [pageSize]);
    console.log("LIST", JSON.stringify({ size, operations: listMetrics.length, unreadQueries: rows(Message, "count").length,
      documents: listMetrics.reduce((sum, entry) => sum + entry.count, 0),
      memberships: rows(ConversationMember, "find"), participants: rows(User, "find"),
      bytes: result.bytes, times: [times[0], times[4], times.at(-1)] }));
  }
});

test("conversation list scopes population to visible pages and preserves read-marker behavior", async t => {
  seedList(23);
  t.mock.method(Message.collection, "countDocuments", async filter => messages.filter(row => matches(row, filter)).length);
  const recent = conversations.at(-1);
  const withdrawn = messages.at(-2);
  recent.deletedFor.push({ user: alice });
  withdrawn.isUnsent = true;
  users[0].blockedUsers.push(memberships.at(-3).userId);
  const first = (await getList()).body.data;
  const last = (await getList(2)).body.data;
  assert.deepEqual([...first, ...last].map(row => row.conversationId),
    conversations.slice(0, -1).reverse().map(row => String(row._id)));
  assert.equal(first[0].lastMessage, null);
  assert.equal(first[0].lastMessageId, null);
  assert.equal(first[0].unreadCount, 1);
  assert.equal(last.length, 2);
  const [filter, options] = ConversationMember.collection.find.mock.calls.at(-1).arguments;
  assert.deepEqual(filter.conversationId.$in.map(String), last.map(row => row.conversationId));
  assert.equal(options.projection.conversationId, 1);
  assert.equal(options.projection.userId, 1);
  listMetrics = [];
  assert.deepEqual((await getList(3)).body.data, []);
  assert.equal(listMetrics.length, 2);
  await markAsReadService(first[0].conversationId, ids.alice);
  assert.equal((await getList()).body.data[0].unreadCount, 0);
  const membership = memberships.findIndex(row => String(row.conversationId) === first[0].conversationId && String(row.userId) === ids.alice);
  memberships.splice(membership, 1);
  assert.ok((await getList()).body.data.every(row => row.conversationId !== first[0].conversationId));
  memberships.length = 0;
  listMetrics = [];
  assert.deepEqual((await getList()).body.data, []);
  assert.equal(listMetrics.length, 1);
});

test("conversation list checks preview visibility after unread work settles", async t => {
  seedList(1);
  let release, entered;
  const countStarted = new Promise(resolve => { entered = resolve; });
  t.mock.method(Message.collection, "countDocuments", () => new Promise(resolve => {
    release = resolve;
    entered();
  }));
  const response = getList();
  await countStarted;
  messages[0].isUnsent = true;
  release(1);
  const [row] = (await response).body.data;
  assert.equal(row.lastMessage, null);
  assert.equal(row.unreadCount, 1);
});

function send(senderId, extra = {}) {
  return createMessage({ conversationId: ids.chat, senderId, content: "hello", ...extra });
}

function keyedSends(t) {
  t.mock.method(Message, "listIndexes", async () => [{ ...messageSubmissionIndex, unique: true }]);
  const client = new mongo.MongoClient("mongodb://127.0.0.1:1");
  t.after(() => client.close());
  let commits = Promise.resolve();
  t.mock.method(Message.db, "transaction", callback => {
    const transaction = commits.then(async () => {
      const session = client.startSession();
      const staged = [];
      stagedWrites.set(session, staged);
      try {
        const result = await callback(session);
        staged.forEach(apply => apply());
        return result;
      } finally {
        await session.endSession();
      }
    });
    commits = transaction.catch(() => {});
    return transaction;
  });
  return { clientMessageId: crypto.randomUUID() };
}

test("keyed sends require the partial unique index and preserve legacy writes", async t => {
  const [key, index] = Message.schema.indexes().find(([, options]) => options.name === messageSubmissionIndex.name);
  assert.deepEqual(key, { senderId: 1, clientMessageId: 1 });
  assert.equal(index.unique, true);
  assert.equal(index._autoIndex, false);
  assert.deepEqual(index.partialFilterExpression, { clientMessageId: { $type: "string" } });
  t.mock.method(Message, "listIndexes", async () => [{ ...messageSubmissionIndex, unique: false }]);
  await assert.rejects(send(ids.alice, { clientMessageId: crypto.randomUUID() }), { statusCode: 503 });
  await assert.rejects(send(ids.alice, { clientMessageId: null }), { statusCode: 400 });
  assert.equal(Message.collection.insertOne.mock.callCount(), 0);
  const [{ message: first }, { message: second }] = await Promise.all([send(ids.alice), send(ids.alice)]);
  assert.notEqual(String(first._id), String(second._id));
  assert.equal(first.clientMessageId, undefined);
});

test("repeated keyed requests return the current canonical DTO with no summary or restore writes", async t => {
  const submission = keyedSends(t);
  conversations[0].deletedFor.push({ user: bob, deletedAt: new Date() });
  const first = await send(ids.alice, submission);
  assert.equal(first.restoredChat, true);
  await editMessage(String(first.message._id), ids.alice, "edited");
  const next = await send(ids.alice, { ...submission, clientMessageId: crypto.randomUUID(), content: "newer" });
  await deleteChatForUserService(ids.chat, ids.bob);
  const summaryWrites = Conversation.collection.findOneAndUpdate.mock.callCount();
  const retry = await send(ids.alice, submission);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.restoredChat, false);
  assert.equal(String(retry.message._id), String(first.message._id));
  const own = await serializeForViewer(retry.message, ids.alice);
  assert.equal(own.content, "edited");
  assert.equal(own.clientMessageId, submission.clientMessageId);
  assert.equal("submissionFingerprint" in own, false);
  assert.equal("clientMessageId" in await serializeForViewer(retry.message, ids.bob), false);
  assert.equal(String(conversations[0].lastMessageId), String(next.message._id));
  assert.equal(String(conversations[0].deletedFor[0].user), ids.bob);
  assert.equal(Message.collection.insertOne.mock.callCount(), 2);
  assert.equal(Conversation.collection.findOneAndUpdate.mock.callCount(), summaryWrites);
});

test("concurrent keyed sends converge through the unique constraint with one summary update", async t => {
  const submission = keyedSends(t);
  const attempts = await Promise.all([send(ids.alice, submission), send(ids.alice, submission)]);
  assert.equal(attempts.filter(result => result.duplicate).length, 1);
  assert.equal(String(attempts[0].message._id), String(attempts[1].message._id));
  assert.equal(Message.collection.insertOne.mock.callCount(), 2);
  assert.equal(messages.filter(row => row.clientMessageId === submission.clientMessageId).length, 1);
  assert.equal(Conversation.collection.findOneAndUpdate.mock.callCount(), 1);
});

test("a failed summary write rolls back the keyed insert and the same key can be retried", async t => {
  const submission = keyedSends(t);
  const update = Conversation.collection.findOneAndUpdate;
  update.mock.mockImplementationOnce(async () => { throw Error("summary write failed"); });
  await assert.rejects(send(ids.alice, submission), /summary write failed/);
  assert.equal(messages.some(row => row.clientMessageId === submission.clientMessageId), false);
  const retry = await send(ids.alice, submission);
  assert.equal(retry.duplicate, false);
  assert.equal(String(conversations[0].lastMessageId), String(retry.message._id));
});

test("sender-scoped keys reject conflicting content, conversation and replies", async t => {
  const submission = keyedSends(t);
  memberships.push({ conversationId: foreignChat, userId: alice });
  await send(ids.alice, { ...submission, replyTo: messageId });
  const conflict = { statusCode: 409, code: "MESSAGE_ID_CONFLICT" };
  await assert.rejects(send(ids.alice, { ...submission, replyTo: messageId, content: "changed" }), conflict);
  await assert.rejects(send(ids.alice, { ...submission, replyTo: String(orphan) }), conflict);
  await assert.rejects(send(ids.alice, submission), conflict);
  await assert.rejects(send(ids.alice, { ...submission, conversationId: String(foreignChat) }), conflict);
  await deleteMessageForUser(messageId, ids.alice);
  const retried = await send(ids.alice, { ...submission, replyTo: messageId });
  assert.equal(retried.duplicate, true);
  assert.equal((await serializeForViewer(retried.message, ids.alice)).replyTo, null);
  assert.equal((await send(ids.bob, submission)).duplicate, false);
  assert.equal(Message.collection.insertOne.mock.callCount(), 2);
});

test("duplicate requests recheck account, membership, blocking, deletion and withdrawal", async t => {
  const submission = keyedSends(t);
  const first = await send(ids.alice, submission);
  const [member] = memberships.splice(0, 1);
  await assert.rejects(send(ids.alice, submission), { statusCode: 404 });
  memberships.unshift(member);
  users[1].blockedUsers = [alice];
  await assert.rejects(send(ids.alice, submission), { statusCode: 403 });
  users[1].blockedUsers = [];
  const [account] = users.splice(0, 1);
  await assert.rejects(send(ids.alice, submission), { statusCode: 401 });
  users.unshift(account);
  await deleteChatForUserService(ids.chat, ids.alice);
  await assert.rejects(send(ids.alice, submission), { statusCode: 404 });
  conversations[0].deletedFor = [];
  await unsendMessage(String(first.message._id), ids.alice);
  await assert.rejects(send(ids.alice, submission), { statusCode: 404 });
  assert.equal(messages.find(row => row.clientMessageId === submission.clientMessageId).submissionFingerprint, undefined);
  const privateSubmission = { clientMessageId: crypto.randomUUID() };
  const privateMessage = await send(ids.alice, privateSubmission);
  await deleteMessageForUser(String(privateMessage.message._id), ids.alice);
  await assert.rejects(send(ids.alice, privateSubmission), { statusCode: 404 });
  assert.equal(Message.collection.insertOne.mock.callCount(), 2);
});

test("invalid IDs, absent conversations and non-members cannot read or mutate", async () => {
  await assert.rejects(getConversationMessages("invalid", ids.alice), { statusCode: 400 });
  await assert.rejects(getConversationMessages(String(orphan), ids.alice), { statusCode: 404 });
  for (const operation of [
    () => send(ids.outsider), () => getConversationMessages(ids.chat, ids.outsider),
    () => getMessageInfo(messageId, ids.outsider), () => deleteMessageForUser(messageId, ids.outsider),
    () => editMessage(messageId, ids.outsider, "edited"), () => unsendMessage(messageId, ids.outsider),
    () => markAsReadService(ids.chat, ids.outsider), () => deleteChatForUserService(ids.chat, ids.outsider),
  ]) {
    await assert.rejects(operation(), { statusCode: 404 });
  }
  for (const model of [Message, Conversation, ConversationMember]) {
    for (const method of ["insertOne", "updateOne", "updateMany", "findOneAndUpdate"]) {
      assert.equal(model.collection[method].mock.callCount(), 0);
    }
  }
});

test("members can send, with blocking and reply validation before any write", async () => {
  await assert.rejects(send(ids.bob, { replyTo: String(foreignMessage) }), { statusCode: 404 });
  await assert.rejects(send(ids.bob, { replyTo: {} }), { statusCode: 400 });
  for (const [blocker, blocked] of [[users[0], bob], [users[1], alice]]) {
    blocker.blockedUsers.push(blocked);
    await assert.rejects(send(ids.bob), { statusCode: 403 });
    blocker.blockedUsers.pop();
  }
  assert.equal(Message.collection.insertOne.mock.callCount(), 0);
  const result = await send(ids.bob, { replyTo: messageId });
  assert.equal(String(result.message.senderId), ids.bob);
  assert.equal(String(result.message.replyTo), messageId);
  assert.equal((await getConversationMessages(ids.chat, ids.alice)).length, 2);
});

test("legacy cross-conversation replies are hidden and retained in storage", async () => {
  const [message] = await getConversationMessages(ids.chat, ids.bob);
  assert.equal(message.content, "fixture message");
  assert.equal(message.replyTo, null);
  assert.equal((await getMessageInfo(messageId, ids.bob)).replyTo, null);
  assert.equal((await editMessage(messageId, ids.alice, "edited")).replyTo, null);
  assert.equal((await unsendMessage(messageId, ids.alice)).replyTo, null);
  assert.equal(String(messages[0].replyTo), String(foreignMessage));
});

test("ownership, edit window, current membership, and delete-for-me remain enforced", async () => {
  await assert.rejects(editMessage(messageId, ids.bob, "edited"), { statusCode: 403 });
  await assert.rejects(unsendMessage(messageId, ids.bob), { statusCode: 403 });
  messages[0].createdAt = new Date(Date.now() - 16 * 60 * 1000);
  await assert.rejects(editMessage(messageId, ids.alice, "edited"), { statusCode: 409 });
  await deleteMessageForUser(messageId, ids.bob);
  assert.deepEqual(await getConversationMessages(ids.chat, ids.bob), []);
  await assert.rejects(getMessageInfo(messageId, ids.bob), { statusCode: 404 });
  await markAsReadService(ids.chat, ids.bob);
  await deleteChatForUserService(ids.chat, ids.bob);
  assert.ok(memberships[1].lastReadAt instanceof Date);
  assert.equal(String(conversations[0].deletedFor[0].user), ids.bob);
  memberships.splice(0, 1);
  await assert.rejects(unsendMessage(messageId, ids.alice), { statusCode: 404 });
  assert.equal(messages[0].isUnsent, false);
});


function socketFixture() {
  const sockets = [];
  const emitted = [];
  const io = {
    in: rooms => ({
      fetchSockets: async () => sockets.filter(socket => rooms.some(room => socket.rooms.has(room))),
    }),
    to: rooms => ({ emit: (event, data) => emitted.push({ rooms: [rooms].flat(), event, data }) }),
  };
  function connect(userId) {
    const handlers = new Map();
    const socket = {
      id: `socket-${userId}-${crypto.randomUUID()}`, connected: true, data: { userId, sessionExpiresAt: Date.now() + 60_000 }, rooms: new Set(),
      on: (event, handler) => handlers.set(event, handler),
      join: async room => socket.rooms.add(room),
      emit: (event, data) => emitted.push({ rooms: [socket.id], event, data }),
      request: (event, ...args) => handlers.get(event)(...args),
      leave: async room => socket.rooms.delete(room),
    };
    sockets.push(socket);
    registerHandlers(io, socket);
    return socket;
  }
  return { connect, emitted, sockets };
}

test("read receipt workload keeps the wire payload and database operation counts", async t => {
  for (const size of [1, 10, 50, 100]) await t.test(String(size), async () => {
    messages.splice(0, messages.length, ...Array.from({ length: size }, () => ({
      _id: new Types.ObjectId(), conversationId: chat, senderId: alice, status: "sent",
      content: encrypt("fixture message"), deletedFor: [], isUnsent: false, createdAt: new Date(),
    })));
    const { connect, emitted } = socketFixture();
    const reader = connect(ids.bob);
    const methods = [ConversationMember.collection.findOne, Conversation.collection.findOne,
      User.collection.findOne, ConversationMember.collection.find, Message.collection.find, Message.collection.updateMany];
    const before = methods.map(method => method.mock.callCount());
    const start = performance.now();
    await reader.request("mark_read", { conversationId: ids.chat });
    const elapsedMs = performance.now() - start;
    const operations = methods.map((method, i) => method.mock.callCount() - before[i]);
    const projection = Message.collection.find.mock.calls.at(-1).arguments[1]?.projection;
    assert.deepEqual(projection, { _id: 1, senderId: 1 });
    assert.ok(User.collection.findOne.mock.calls.slice(-2)
      .every(call => call.arguments[1]?.projection?.["privacySettings.readReceipts"] === 1));
    const receipts = emitted.filter(event => event.event === "messages_read");
    const expected = { conversationId: ids.chat, readerId: ids.bob, messageIds: messages.map(row => row._id) };
    assert.deepEqual(receipts.map(event => event.data), [expected, expected]);
    assert.deepEqual(operations, [1, 1, 2, 1, 1, 1]);
    assert.ok(messages.every(row => row.status === "read"));
    console.log("RECEIPT SERVER", JSON.stringify({ size, operations, projection: projection ?? null,
      payloadBytes: Buffer.byteLength(JSON.stringify(expected)), elapsedMs }));
  });
});

test("read receipt privacy remains reciprocal and sender fan-out stays scoped", async () => {
  const { connect, emitted } = socketFixture();
  const first = messages[0];
  const [sender, reader] = users;
  const readerSocket = connect(ids.bob);
  const senderSockets = [connect(ids.alice), connect(ids.alice)];
  for (const socket of senderSockets) await socket.join(`user_${ids.alice}`);
  const otherReaderTab = connect(ids.bob);
  const request = { conversationId: ids.chat };
  reader.privacySettings.readReceipts = false;
  await readerSocket.request("mark_read", request);
  assert.equal(Message.collection.find.mock.callCount(), 0);
  reader.privacySettings.readReceipts = true;
  sender.privacySettings.readReceipts = false;
  await readerSocket.request("mark_read", request);
  assert.equal(Message.collection.updateMany.mock.callCount(), 0);
  assert.equal(emitted.length, 0);

  sender.privacySettings.readReceipts = true;
  reader.blockedUsers.push(alice);
  first.isUnsent = true;
  first.deletedFor.push(bob);
  await readerSocket.request("mark_read", request);
  assert.equal(first.status, "read");
  assert.equal(first.isUnsent, true);
  assert.deepEqual(first.deletedFor, [bob]);
  assert.equal(messages[1].status, "sent");
  assert.deepEqual(emitted.map(event => event.rooms), [[`user_${ids.alice}`], [readerSocket.id]]);
  assert.equal(emitted.some(event => event.rooms.includes(otherReaderTab.id)), false);
  for (const event of emitted) {
    assert.equal(event.event, "messages_read");
    assert.deepEqual(event.data, { conversationId: ids.chat, readerId: ids.bob, messageIds: [first._id] });
  }
  await readerSocket.request("mark_read", request);
  assert.equal(Message.collection.updateMany.mock.callCount(), 1);
  assert.equal(emitted.length, 2);
});

test("socket handlers use authenticated identity and exclude stale room members", async () => {
  const { connect, emitted, sockets } = socketFixture();
  const sender = connect(ids.alice);
  const recipient = connect(ids.bob);
  const stranger = connect(ids.outsider);
  users[1].privacySettings.readReceipts = false;
  await recipient.request("mark_read", { conversationId: ids.chat });
  assert.equal(messages[0].status, "sent");
  assert.equal(Message.collection.updateMany.mock.callCount(), 0);
  users[1].privacySettings.readReceipts = true;
  for (const socket of sockets) await socket.request("register_user");
  const replies = [];
  for (let n = 0; n < 5; n++) await sender.request("register_user", reply => replies.push(reply));
  assert.deepEqual(replies, Array(5).fill({ ok: true }));
  let snapshot;
  await sender.request("get_online_users", result => { snapshot = result; });
  assert.equal(snapshot.ok, true);
  assert.ok(snapshot.users.includes(ids.alice));
  const select = async (socket, conversationId) => {
    let result;
    await socket.request("set_active_conversation", { conversationId }, reply => { result = reply; });
    return result;
  };
  assert.equal((await select(sender, ids.chat)).ok, true);
  assert.ok(sender.rooms.has(ids.chat));
  assert.equal((await select(stranger, ids.chat)).code, "UNAVAILABLE");
  assert.equal((await select(sender, null)).ok, true);
  assert.ok(!sender.rooms.has(ids.chat));
  assert.ok(sender.rooms.has(`user_${ids.alice}`));
  await sender.request("join_conversation", ids.chat.toUpperCase());
  assert.ok(sender.rooms.has(ids.chat));
  await stranger.request("join_conversation", ids.chat);
  assert.equal(emitted.at(-1).event, "join_conversation_failed");
  assert.ok(!stranger.rooms.has(ids.chat));
  stranger.rooms.add(ids.chat);
  emitted.length = 0;

  const request = { conversationId: ids.chat, senderId: ids.alice, userId: ids.alice, messageId, content: "hello" };
  for (const event of ["send_message", "unsend_message", "mark_read", "typing", "stop_typing"]) {
    await stranger.request(event, request);
  }
  assert.deepEqual(emitted.map(entry => entry.event), ["message_failed", "unsend_failed"]);
  assert.equal(Message.collection.insertOne.mock.callCount(), 0);
  assert.equal(Message.collection.updateMany.mock.callCount(), 0);
  assert.equal(Message.collection.findOneAndUpdate.mock.callCount(), 0);

  emitted.length = 0;
  await recipient.request("send_message", { ...request, replyTo: messageId, tempId: "local" });
  const [delivery] = emitted;
  assert.equal(delivery.event, "receive_message");
  assert.deepEqual(delivery.rooms, [sender.id, recipient.id]);
  assert.equal(String(delivery.data.senderId), ids.bob);
  assert.equal(delivery.data.tempId, "local");
  assert.equal(delivery.data.replyTo.content, "fixture message");

  for (const event of ["typing", "stop_typing"]) {
    await sender.request(event, request);
    assert.deepEqual(emitted.at(-1), {
      rooms: [`user_${ids.bob}`], event, data: { conversationId: ids.chat, userId: ids.alice },
    });
  }
  sender.data.privacy.showOnlineStatus = false;
  const beforePrivateTyping = emitted.length;
  await sender.request("typing", request);
  await sender.request("stop_typing", request);
  assert.equal(emitted.length, beforePrivateTyping);

  await recipient.request("mark_read", request);
  assert.equal(messages[0].status, "read");
  assert.equal(emitted.at(-1).data.readerId, ids.bob);

  await sender.request("unsend_message", { ...request, conversationId: String(foreignChat) });
  assert.equal(emitted.at(-1).event, "unsend_failed");
  assert.equal(messages[0].isUnsent, false);
  await sender.request("unsend_message", request);
  assert.equal(emitted.at(-1).event, "message_unsent");
  assert.deepEqual(emitted.at(-1).rooms, [sender.id, recipient.id]);
  assert.equal(messages[0].isUnsent, true);
});

test("concurrent socket retries emit one delivery and restore, plus a private canonical confirmation", async t => {
  const { connect, emitted } = socketFixture();
  const submission = { ...keyedSends(t), conversationId: ids.chat, replyTo: messageId, content: "hello" };
  const sender = connect(ids.alice);
  const retrySocket = connect(ids.alice);
  const recipient = connect(ids.bob);
  conversations[0].deletedFor.push({ user: bob, deletedAt: new Date() });
  messages[0].deletedFor.push(bob);
  await recipient.request("register_user");
  await Promise.all([sender.request("send_message", { ...submission, tempId: "first" }),
    retrySocket.request("send_message", { ...submission, tempId: "retry" })]);
  const deliveries = emitted.filter(entry => entry.event === "receive_message");
  assert.equal(deliveries.length, 2);
  const peer = deliveries.find(entry => entry.rooms.includes(recipient.id));
  const own = deliveries.find(entry => !entry.rooms.includes(recipient.id));
  assert.deepEqual(peer.rooms, [recipient.id]);
  assert.equal(peer.data.replyTo, null);
  assert.equal("tempId" in peer.data, false);
  assert.equal("clientMessageId" in peer.data, false);
  assert.equal(own.data.replyTo.content, "fixture message");
  assert.equal(own.data.clientMessageId, submission.clientMessageId);
  const confirmations = emitted.filter(entry => entry.event === "message_confirmed");
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].rooms.length, 1);
  assert.ok([sender.id, retrySocket.id].includes(confirmations[0].rooms[0]));
  assert.notEqual(confirmations[0].rooms[0], own.rooms[0]);
  assert.equal(String(confirmations[0].data._id), String(own.data._id));
  assert.equal(confirmations[0].data.content, "hello");
  assert.equal(own.data.tempId === "first" ? confirmations[0].data.tempId : own.data.tempId, "retry");
  assert.equal(emitted.filter(entry => entry.event === "chatRestored").length, 1);
  assert.equal(Conversation.collection.findOneAndUpdate.mock.callCount(), 1);
  await retrySocket.request("send_message", { ...submission, content: "conflict", tempId: "wrong" });
  assert.equal(emitted.at(-1).data.code, "MESSAGE_ID_CONFLICT");
  memberships.splice(0, 1);
  await sender.request("send_message", submission);
  assert.equal(emitted.at(-1).event, "message_failed");
  assert.equal("content" in emitted.at(-1).data, false);
  const beforeExpiry = emitted.length;
  sender.data.sessionExpiresAt = Date.now() - 1;
  await sender.request("send_message", submission);
  assert.equal(emitted.length, beforeExpiry);
});


const tie = "2026-12-14T09:15:30.123Z";
const oid = n => new Types.ObjectId(n.toString(16).padStart(24, "0"));
const row = (n, options = {}) => ({
  _id: oid(n), conversationId: chat, senderId: alice, createdAt: new Date(tie),
  content: encrypt("fixture"), deletedFor: [], status: "sent", ...options,
});
const optionsFor = (cursor, limit = "2") => parseMessagePagination({
  pagination: "cursor", limit, ...(cursor ? { beforeCreatedAt: cursor.createdAt, beforeId: cursor.id } : {}),
});
const pageIds = result => result.messages.map(row => String(row._id));

test("compound pagination walks timestamp ties across pages and keeps the lookahead eligible", async () => {
  messages.splice(0, messages.length, row(1), row(6), row(4), row(3), row(2), row(5));
  const head = await getMessageHistory(ids.chat, ids.alice, optionsFor());
  assert.deepEqual(pageIds(head), [String(oid(5)), String(oid(6))]);
  assert.deepEqual(head.nextCursor, { id: String(oid(5)), createdAt: tie });
  assert.equal(head.hasMore, true);
  const [query, opts] = Message.collection.find.mock.calls[0].arguments;
  assert.equal(String(query.conversationId), ids.chat);
  assert.equal(opts.limit, 3);
  const middle = await getMessageHistory(ids.chat, ids.alice, optionsFor(head.nextCursor));
  assert.deepEqual(pageIds(middle), [String(oid(3)), String(oid(4))]);
  const tail = await getMessageHistory(ids.chat, ids.alice, optionsFor(middle.nextCursor));
  assert.deepEqual(pageIds(tail), [String(oid(1)), String(oid(2))]);
  assert.equal(tail.hasMore, false);
  assert.equal(tail.nextCursor, null);
  assert.deepEqual(await getMessageHistory(ids.chat, ids.alice, optionsFor({ createdAt: tie, id: String(oid(1)) })),
    { messages: [], nextCursor: null, hasMore: false });
});

test("compound boundary survives deletion and foreign cursors, preserving visibility and replies", async () => {
  const older = row(1, { createdAt: new Date("2026-12-14T09:15:30.122Z") });
  messages.splice(0, messages.length, older, row(2), row(3, { deletedFor: [alice] }), row(4),
    row(5, { replyTo: older._id }), row(8, { conversationId: foreignChat }), row(7, { replyTo: oid(8) }));
  const head = await getMessageHistory(ids.chat, ids.alice, optionsFor());
  assert.deepEqual(pageIds(head), [String(oid(5)), String(oid(7))]);
  assert.equal(String(head.messages[0].replyTo._id), String(older._id));
  assert.equal(head.messages[1].replyTo, null);
  messages.splice(messages.findIndex(item => String(item._id) === head.nextCursor.id), 1);
  messages.push(row(9));
  const middle = await getMessageHistory(ids.chat, ids.alice, optionsFor(head.nextCursor));
  assert.deepEqual(pageIds(middle), [String(oid(2)), String(oid(4))]);
  const tail = await getMessageHistory(ids.chat, ids.alice, optionsFor(middle.nextCursor));
  assert.deepEqual(pageIds(tail), [String(older._id)]);
  const foreign = await getMessageHistory(ids.chat, ids.alice, optionsFor({ createdAt: tie, id: String(oid(8)) }));
  assert.deepEqual(pageIds(foreign), [String(oid(4)), String(oid(7))]);
  await assert.rejects(getMessageHistory(ids.chat, ids.outsider, optionsFor(head.nextCursor)), { statusCode: 404 });
  messages.splice(0, messages.length);
  assert.deepEqual(await getMessageHistory(ids.chat, ids.alice, optionsFor()), { messages: [], hasMore: false, nextCursor: null });
});

test("lookahead rows are neither populated nor decrypted; legacy service retains an array", async t => {
  messages.splice(0, messages.length, row(1, { replyTo: oid(1) }), row(2), row(3));
  const populate = t.mock.method(Message, "populate");
  assert.deepEqual(pageIds(await getMessageHistory(ids.chat, ids.alice, optionsFor())), [String(oid(2)), String(oid(3))]);
  assert.deepEqual(populate.mock.calls[0].arguments[0].map(row => String(row._id)).sort(), [String(oid(2)), String(oid(3))]);
  assert.ok(Array.isArray(await getConversationMessages(ids.chat, ids.alice)));
});

test("pagination parser rejects invalid, duplicate, partial, mixed and oversized inputs", () => {
  const valid = { pagination: "cursor", beforeCreatedAt: tie, beforeId: String(oid(1)) };
  assert.deepEqual(parseMessagePagination({}), { mode: "legacy", limit: 20 });
  assert.equal(parseMessagePagination(valid).before.createdAt.toISOString(), tie);
  assert.equal(String(parseMessagePagination(valid).before.id), String(oid(1)));
  for (const query of [
    { ...valid, beforeId: "g".repeat(24) }, { ...valid, beforeId: "" },
    { ...valid, beforeId: undefined }, { ...valid, beforeId: valid.beforeId.repeat(100) },
    { ...valid, beforeId: [valid.beforeId, valid.beforeId] },
    { ...valid, beforeCreatedAt: "2026-02-30T00:00:00.000Z" },
    { ...valid, beforeCreatedAt: "2026-12-14T09:15:30Z" },
    { ...valid, pagination: undefined }, { ...valid, before: tie },
    { before: [] }, { before: "" }, { before: "2026-02-30" }, { "beforeId[]": valid.beforeId },
  ]) assert.throws(() => parseMessagePagination(query), { statusCode: 400, code: "INVALID_MESSAGE_CURSOR" });
  for (const pagination of ["", "unknown", ["cursor", "cursor"]])
    assert.throws(() => parseMessagePagination({ pagination }), { statusCode: 400, code: "INVALID_MESSAGE_PAGINATION" });
  for (const limit of ["0", "51", "-2", "100000", "2.5", "2a", ["20", "20"]])
    for (const pagination of [undefined, "cursor"])
      assert.throws(() => parseMessagePagination({ pagination, limit }), { statusCode: 400, code: "INVALID_MESSAGE_LIMIT" });
});
test("private deletions hide only the viewer's reply preview across both history contracts and info", async () => {
  const parent = (await send(ids.bob, { replyTo: messageId })).message;
  const parentId = String(parent._id);
  const histories = async viewer => [
    await getConversationMessages(ids.chat, viewer),
    (await getMessageHistory(ids.chat, viewer, optionsFor())).messages,
  ];
  for (const viewer of [ids.alice, ids.bob]) {
    for (const page of await histories(viewer)) {
      assert.equal(page.find(row => String(row._id) === parentId).replyTo.content, "fixture message");
    }
  }
  messages[0].internalFixtureSecret = "never public";
  await deleteMessageForUser(messageId, ids.alice);
  assert.ok(messages[0].deletedFor.some(id => String(id) === ids.alice));
  await assert.rejects(getMessageInfo(messageId, ids.alice), { statusCode: 404 });
  await assert.rejects(send(ids.alice, { replyTo: messageId }), { statusCode: 404 });
  for (const viewer of [ids.alice, ids.bob]) {
    const visible = viewer === ids.bob;
    for (const page of await histories(viewer)) {
      assert.equal(page.some(row => String(row._id) === messageId), visible);
      const reply = page.find(row => String(row._id) === parentId).replyTo;
      assert.equal(reply?.content ?? null, visible ? "fixture message" : null);
      assert.doesNotMatch(JSON.stringify(page), /deletedFor|authTag|cipherText|keyVersion|internalFixtureSecret|__v/);
    }
    const info = await getMessageInfo(parentId, viewer);
    assert.equal(info.replyTo?.content ?? null, visible ? "fixture message" : null);
    assert.doesNotMatch(JSON.stringify(info), /deletedFor|authTag|cipherText|email|internalFixtureSecret/);
  }
  await deleteMessageForUser(messageId, ids.bob);
  assert.equal((await getMessageInfo(parentId, ids.bob)).replyTo, null);
  assert.equal(String(parent.replyTo), messageId);
});

test("conversation previews read the current visible canonical message in one batch", async () => {
  const { canonicalPreviews } = await import("../dist/services/conversation.service.js");
  const list = [{ _id: chat, lastMessageId: localMessage, lastMessage: "obsolete" },
    { _id: foreignChat, lastMessageId: localMessage, lastMessage: "foreign" }];
  const preview = async viewer => (await canonicalPreviews(list, viewer)).get(ids.chat) ?? null;
  assert.equal(await preview(ids.alice), "fixture message");
  assert.equal(Message.collection.find.mock.callCount(), 1);
  assert.equal((await canonicalPreviews(list, ids.alice)).has(String(foreignChat)), false);
  await editMessage(messageId, ids.alice, "current edit");
  assert.equal(await preview(ids.bob), "current edit");
  await deleteMessageForUser(messageId, ids.bob);
  assert.equal(await preview(ids.bob), null);
  assert.equal(await preview(ids.alice), "current edit");
  await unsendMessage(messageId, ids.alice);
  assert.equal(await preview(ids.alice), null);
  messages.length = 0;
  assert.equal(await preview(ids.alice), null);
});

test("socket reply delivery groups trusted sockets by visibility including a sender outside the room", async () => {
  const { emitMessageToViewers } = await import("../dist/socket/conversationRecipients.js");
  const { replyPopulation } = await import("../dist/utils/messageDto.js");
  const parent = (await send(ids.bob, { replyTo: messageId })).message;
  await deleteMessageForUser(messageId, ids.alice);
  await parent.populate(replyPopulation(chat));
  const deliveries = [];
  const sockets = [ids.alice, ids.alice, ids.bob, ids.outsider].map((userId, i) => ({ id: String(i), data: { userId } }));
  const origin = { id: "origin", connected: true, data: { userId: ids.bob, sessionExpiresAt: Date.now() + 10000 } };
  const io = { in: () => ({ fetchSockets: async () => sockets }), to: ids => ({ emit: (_event, payload) => {
    for (const id of ids) deliveries.push([id, payload]);
  } }) };
  await emitMessageToViewers(io, parent, new Set([ids.alice, ids.bob]), "receive_message", origin, "temp");
  assert.equal(deliveries.length, 4);
  for (const [id, dto] of deliveries) {
    assert.equal(dto.replyTo?.content ?? null, ["2", "origin"].includes(id) ? "fixture message" : null);
    assert.equal(dto.tempId, "temp");
    assert.equal(String(dto._id), String(parent._id));
    assert.doesNotMatch(JSON.stringify(dto), /deletedFor|cipherText|authTag/);
  }
});
test("serialization excludes unknown document fields and keeps unsent and missing reply previews safe", async () => {
  const { messageDto } = await import("../dist/utils/messageDto.js");
  const { serializeForViewer } = await import("../dist/services/message.service.js");
  const parent = (await send(ids.bob, { replyTo: messageId })).message;
  const dto = await serializeForViewer(parent, ids.bob);
  const injected = { ...parent.toObject(), unexpectedInternal: "private", __v: 10,
    replyTo: { ...parent.replyTo.toObject(), internalNested: "private" } };
  const projected = messageDto(injected, ids.bob);
  assert.deepEqual(Object.keys(projected).sort(), ["_id","conversationId","senderId","content","status",
    "isEdited","editedAt","isUnsent","createdAt","updatedAt","replyTo"].sort());
  assert.equal(projected.replyTo.content, "fixture message");
  assert.doesNotMatch(JSON.stringify(projected), /unexpectedInternal|internalNested|deletedFor|__v|cipherText|authTag/);
  assert.equal(dto.content, "hello");
  await unsendMessage(messageId, ids.alice);
  const after = await getMessageInfo(String(parent._id), ids.bob);
  assert.equal(after.replyTo.isUnsent, true);
  assert.equal(after.replyTo.content, "");
  messages.splice(messages.findIndex(row => String(row._id) === messageId), 1);
  assert.equal((await getMessageInfo(String(parent._id), ids.bob)).replyTo, null);
});
test("conversation list exposes only the authenticated membership window with safe summaries", async t => {
  const { getUserConversationsService } = await import("../dist/services/conversation.service.js");
  conversations[0].lastMessageId = localMessage;
  conversations[0].lastMessage = "obsolete private preview";
  conversations[0].type = "direct";
  t.mock.method(Message.collection, "countDocuments", async () => 7);
  const outsiderPage = await getUserConversationsService(ids.outsider);
  assert.ok(outsiderPage.every(row => String(row.conversationId) !== ids.chat));
  const [summary] = await getUserConversationsService(ids.alice, 1, 20);
  assert.equal(summary.lastMessage, "fixture message");
  assert.equal(summary.unreadCount, 7);
  const [, options] = Conversation.collection.find.mock.calls.at(-1).arguments;
  assert.equal(options.limit, 20);
  assert.deepEqual(options.sort, { updatedAt: -1 });
  assert.doesNotMatch(JSON.stringify(summary), /obsolete private preview|deletedFor|cipherText|authTag/);
});

test("conversation responses apply bilateral presence privacy and omit unknown settings", async t => {
  const { getUserConversationsService, createConversationService } = await import("../dist/services/conversation.service.js");
  conversations[0].type = "direct";
  const timestamp = new Date("2026-12-01T12:00:00Z");
  users[1].lastSeen = timestamp;
  t.mock.method(Message.collection, "countDocuments", async () => 7);
  for (const [viewer, subject, visible] of [[true, true, true], [true, false, false], [false, true, false], [true, undefined, false], [undefined, true, false]]) {
    users[0].privacySettings = viewer === undefined ? undefined : { showOnlineStatus: viewer };
    users[1].privacySettings = subject === undefined ? undefined : { showOnlineStatus: subject };
    const [summary] = await getUserConversationsService(ids.alice, 1, 20);
    const existing = await createConversationService(ids.alice, ids.bob);
    for (const row of [summary, existing]) {
      assert.equal(String(row.user._id), ids.bob);
      assert.equal(row.user.name, ids.bob);
      assert.equal(row.user.lastSeen?.toISOString(), visible ? timestamp.toISOString() : undefined);
      assert.ok(!Object.hasOwn(row.user, "privacySettings"));
    }
    assert.equal(summary.unreadCount, 7);
  }
  users[0].privacySettings = { showOnlineStatus: true };
  users[1].privacySettings = { showOnlineStatus: true };
  User.collection.findOne.mock.mockImplementation(async () => { throw new Error("viewer lookup unavailable"); });
  const [summary] = await getUserConversationsService(ids.alice);
  assert.equal(summary.user.lastSeen, undefined);
});

test("selected descriptor independently authorizes membership and shares preview, presence and send policy", async () => {
  const { getConversationDescriptorService } = await import("../dist/services/conversation.service.js");
  conversations[0].type = "direct";
  conversations[0].lastMessageId = localMessage;
  users[1].lastSeen = new Date("2026-12-01T12:00:00Z");
  await assert.rejects(getConversationDescriptorService(ids.chat, ids.outsider), { statusCode: 404 });
  await assert.rejects(getConversationDescriptorService("invalid", ids.alice), { statusCode: 400 });
  const visible = await getConversationDescriptorService(ids.chat, ids.alice);
  assert.equal(String(visible.user._id), ids.bob);
  assert.equal(visible.lastMessage, "fixture message");
  assert.equal(visible.canSend, true);
  assert.ok(visible.user.lastSeen);
  users[1].privacySettings.showOnlineStatus = false;
  users[1].blockedUsers.push(alice);
  messages[0].deletedFor.push(alice);
  const hidden = await getConversationDescriptorService(ids.chat, ids.alice);
  assert.equal(hidden.user.lastSeen, undefined);
  assert.equal(hidden.lastMessage, null);
  assert.equal(hidden.lastMessageId, null);
  assert.equal(hidden.canSend, false);
  assert.doesNotMatch(JSON.stringify(hidden), /privacySettings|blockedUsers|deletedFor|cipherText/);
});

test("registration and presence snapshots fail closed for missing settings and require reciprocal opt-in", async () => {
  const members = [true, false, undefined].map(showOnlineStatus => ({ _id: new Types.ObjectId(),
    privacySettings: showOnlineStatus === undefined ? undefined : { showOnlineStatus } }));
  users.push(...members);
  const emitted = [];
  const io = { to: room => ({ emit: (event, data) => emitted.push({ room, event, data }) }) };
  const sockets = members.map(member => {
    const handlers = new Map();
    const socket = { id: String(member._id), connected: true, data: { userId: String(member._id), sessionExpiresAt: Date.now() + 60000 },
      on: (event, handler) => handlers.set(event, handler), join: async () => {}, emit: () => {},
      request: (event, ...args) => handlers.get(event)(...args) };
    registerHandlers(io, socket);
    return socket;
  });
  try {
    for (const socket of sockets) await socket.request("register_user", result => assert.equal(result.ok, true));
    for (const [index, socket] of sockets.entries()) {
      await socket.request("get_online_users", snapshot => {
        assert.equal(snapshot.ok, true);
        if (index !== 0) assert.deepEqual(snapshot.users, []);
        else {
          assert.ok(snapshot.users.includes(sockets[0].id));
          assert.ok(!snapshot.users.includes(sockets[1].id));
          assert.ok(!snapshot.users.includes(sockets[2].id));
        }
      });
    }
    assert.ok(!emitted.some(packet => [sockets[1].id, sockets[2].id].includes(packet.data.userId)));
  } finally {
    for (const socket of sockets) await socket.request("disconnect");
  }
  assert.ok(!emitted.some(packet => [sockets[1].id, sockets[2].id].includes(packet.data.userId)));
});
