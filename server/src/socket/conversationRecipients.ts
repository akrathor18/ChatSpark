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
  event: "receive_message" | "message_edited", origin?: Socket, tempId?: string) {
  const rooms = [String(message.conversationId)];
  if (origin) {
    for (const id of members) if (id !== origin.data.userId) rooms.push(`user_${id}`);
  }
  const candidates = await io.in(rooms).fetchSockets();
  const viewers = new Map(candidates.map(socket => [socket.id, socket.data.userId as string]));
  if (origin?.connected && origin.data.sessionExpiresAt > Date.now()) viewers.set(origin.id, origin.data.userId);
  const groups = new Map<boolean, { viewer: string; sockets: string[] }>();
  const hidden = new Set(message.deletedFor.map(String));
  for (const [socketId, id] of viewers) {
    if (!members.has(id) || hidden.has(id)) continue;
    const visible = Boolean(visibleReply(message, id));
    const group = groups.get(visible) ?? { viewer: id, sockets: [] };
    group.sockets.push(socketId);
    groups.set(visible, group);
  }
  for (const { viewer, sockets } of groups.values()) {
    const dto = messageDto(message, viewer);
    if (event === "message_edited") io.to(sockets).emit(event, { message: dto });
    else io.to(sockets).emit(event, { ...dto, ...(typeof tempId === "string" && { tempId }) });
  }
}
