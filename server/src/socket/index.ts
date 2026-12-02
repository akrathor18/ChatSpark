import type { Server } from "socket.io";
import { requireExistingAccount } from "../services/accountAuthentication.service.js";
import { AppError } from "../utils/AppError.js";
import { verifyAccountToken } from "../utils/accountToken.js";
import { accountSocketRoom } from "./accountSockets.js";
import { registerHandlers } from "./handlers.js";

function socketToken(cookieHeader: string | undefined) {
    const tokenCookie = cookieHeader?.split(";").map(cookie => cookie.trim())
        .find(cookie => cookie.startsWith("token="));
    try {
        return tokenCookie && decodeURIComponent(tokenCookie.slice("token=".length));
    } catch {
        throw new AppError("Unauthorized", 401);
    }
}

export const initSocket = (io: Server) => {
    io.use(async (socket, next) => {
        let room: string | undefined;
        try {
            const userId = verifyAccountToken(socketToken(socket.handshake.headers.cookie));
            await requireExistingAccount(userId);
            room = accountSocketRoom(userId);
            await socket.join(room);
            // Recheck after joining the deletion broadcast room, before enabling handlers.
            await requireExistingAccount(userId);
            socket.data.userId = userId;
        } catch (error) {
            if (room) await socket.leave(room);
            if (!(error instanceof AppError)) console.error("Socket authentication lookup failed");
            next(new Error(error instanceof AppError ? "Unauthorized" : "Authentication service unavailable"));
            return;
        }
        next();
    });

    io.on("connection", socket => {
        registerHandlers(io, socket);
    });
};
