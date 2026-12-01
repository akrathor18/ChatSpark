import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { Types } from "mongoose";
import { Conversation } from "../dist/models/conversations.model.js";
import { ConversationMember } from "../dist/models/conversationMembers.model.js";
import { Message } from "../dist/models/message.model.js";
import { User } from "../dist/models/user.model.js";
import { createMessage, deleteMessageForUser, editMessage, getConversationMessages, getMessageInfo, unsendMessage } from "../dist/services/message.service.js";
import { deleteChatForUserService, markAsReadService } from "../dist/services/conversation.service.js";
import { registerHandlers } from "../dist/socket/handlers.js";
import { encrypt } from "../dist/utils/encryption.js";

const [alice, bob, outsider, chat, foreignChat, localMessage, foreignMessage, orphan] =
  Array.from({ length: 8 }, () => new Types.ObjectId());
const ids = { alice: String(alice), bob: String(bob), outsider: String(outsider), chat: String(chat) };
const messageId = String(localMessage);
let memberships, messages, users, conversations;

function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) => {
    const actual = row[key];
    if (value?.$in) return value.$in.some(id => String(id) === String(actual));
    if (value?.$nin) return !actual.some(id => value.$nin.some(excluded => String(excluded) === String(id)));
    if (value && "$ne" in Object(value)) return actual !== value.$ne;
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
      for (const [key, value] of Object.entries(changes.$addToSet ?? {})) {
        if (!row[key].some(item => String(item) === String(value))) row[key].push(value);
      }
    }
    return found;
  };
  t.mock.method(collection, "findOne", async filter => find(filter)[0] ?? null);
  t.mock.method(collection, "find", filter => ({ toArray: async () => find(filter) }));
  t.mock.method(collection, "insertOne", async row => {
    rows.push(row);
    return { acknowledged: true, insertedId: row._id };
  });
  t.mock.method(collection, "findOneAndUpdate", async (filter, changes) => update(filter, changes)[0] ?? null);
  t.mock.method(collection, "updateOne", async (filter, changes) => ({ modifiedCount: update(filter, changes).length }));
  t.mock.method(collection, "updateMany", async (filter, changes) => ({ modifiedCount: update(filter, changes).length }));
}

beforeEach(t => {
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

function send(senderId, extra = {}) {
  return createMessage({ conversationId: ids.chat, senderId, content: "hello", ...extra });
}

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


test("socket handlers use authenticated identity and exclude stale room members", async () => {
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
      id: `socket-${userId}`, data: { userId }, rooms: new Set(),
      on: (event, handler) => handlers.set(event, handler),
      join: async room => socket.rooms.add(room),
      emit: (event, data) => emitted.push({ rooms: [socket.id], event, data }),
      request: (event, data) => handlers.get(event)(data),
    };
    sockets.push(socket);
    registerHandlers(io, socket);
    return socket;
  }
  const sender = connect(ids.alice);
  const recipient = connect(ids.bob);
  const stranger = connect(ids.outsider);
  users[1].privacySettings.readReceipts = false;
  await recipient.request("mark_read", { conversationId: ids.chat });
  assert.equal(messages[0].status, "sent");
  assert.equal(Message.collection.updateMany.mock.callCount(), 0);
  users[1].privacySettings.readReceipts = true;
  for (const socket of sockets) await socket.request("register_user");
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
  assert.deepEqual(delivery.rooms, [sender.id]);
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

