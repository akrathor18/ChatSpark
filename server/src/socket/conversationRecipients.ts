import type { Server } from "socket.io";

// A socket may still be in a conversation room after its membership is removed.
export async function getConversationRecipientRooms(
  io: Server,
  conversationId: string,
  memberIds: Set<string>,
  personalRoomMemberIds: Iterable<string> = []
) {
  const rooms = [conversationId, ...Array.from(personalRoomMemberIds, id => `user_${id}`)];
  const sockets = await io.in(rooms).fetchSockets();
  return sockets
    .filter(socket => memberIds.has(socket.data.userId))
    .map(socket => socket.id);
}
