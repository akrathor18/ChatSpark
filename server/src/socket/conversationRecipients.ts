import type { Socket } from "socket.io";
import type { IMessage } from "../models/message.model.js";
import { messageDto, visibleReply } from "../utils/messageDto.js";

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


export async function emitMessageToViewers(io: Server, message: IMessage, members: Set<string>,
  event: "receive_message" | "message_edited", origin?: Socket, tempId?: string, includePersonalRooms = false) {
  const rooms = [String(message.conversationId)];
  if (origin || includePersonalRooms) {
    for (const id of members) if (id !== origin?.data.userId) rooms.push(`user_${id}`);
  }
  const candidates = await io.in(rooms).fetchSockets();
  const viewers = new Map(candidates.map(socket => [socket.id, socket.data.userId as string]));
  if (origin) {
    viewers.delete(origin.id);
    if (origin.connected && origin.data.sessionExpiresAt > Date.now()) viewers.set(origin.id, origin.data.userId);
  }
  const groups = new Map<string, { viewer: string; sockets: string[]; includeTempId: boolean }>();
  const hidden = new Set(message.deletedFor.map(String));
  for (const [socketId, id] of viewers) {
    if (!members.has(id) || hidden.has(id)) continue;
    const includeTempId = !message.clientMessageId || socketId === origin?.id;
    const includeClientMessageId = !!message.clientMessageId && id === String(message.senderId);
    const key = JSON.stringify([Boolean(visibleReply(message, id)), includeClientMessageId, includeTempId]);
    const group = groups.get(key) ?? { viewer: id, sockets: [], includeTempId };
    group.sockets.push(socketId);
    groups.set(key, group);
  }
  for (const { viewer, sockets, includeTempId } of groups.values()) {
    const dto = messageDto(message, viewer);
    if (event === "message_edited") io.to(sockets).emit(event, { message: dto });
    else io.to(sockets).emit(event, { ...dto, ...(includeTempId && typeof tempId === "string" && { tempId }) });
  }
}
