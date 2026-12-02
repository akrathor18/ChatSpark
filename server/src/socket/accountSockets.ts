import type { Server } from "socket.io";

export function accountSocketRoom(userId: string) {
    return `account:${userId}`;
}

export function disconnectAccountSockets(io: Server, userId: string) {
    try {
        io.in(accountSocketRoom(userId)).disconnectSockets(true);
    } catch {
        console.error("Deleted account socket cleanup failed");
    }
}
