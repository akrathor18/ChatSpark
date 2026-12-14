import type { Server } from "socket.io";
import { requireExistingAccount } from "../services/accountAuthentication.service.js";
import { AppError } from "../utils/AppError.js";
import { redeemSocketTicket } from "../services/socketTicket.service.js";
import { accountSocketRoom } from "./accountSockets.js";
import { registerHandlers } from "./handlers.js";

export const initSocket = (io: Server) => {
    io.use(async (socket, next) => {
        let room: string | undefined;
        try {
            const { userId, sessionExpiresAt } = await redeemSocketTicket(socket.handshake.auth.ticket, socket.handshake.headers.origin);
            await requireExistingAccount(userId);
            room = accountSocketRoom(userId);
            await socket.join(room);
            // Recheck after joining the deletion broadcast room, before enabling handlers.
            await requireExistingAccount(userId);
            if (sessionExpiresAt <= Date.now()) throw new AppError("Unauthorized", 401);
            socket.data.userId = userId;
            socket.data.sessionExpiresAt = sessionExpiresAt;

        } catch (error) {
            if (room) await socket.leave(room);
            if (!(error instanceof AppError)) console.error("Socket authentication lookup failed");
            const rejected = error instanceof AppError && error.statusCode < 500;
            next(Object.assign(new Error(rejected ? "Unauthorized" : "Authentication service unavailable"), {
                data: { code: rejected ? "TICKET_REJECTED" : "TEMPORARILY_UNAVAILABLE" },
            }));
            return;
        }
        next();
    });

    io.on("connection", socket => {
        const { sessionExpiresAt } = socket.data;
        const expired = () => Date.now() >= sessionExpiresAt;
        if (expired()) {
            socket.disconnect(true);
            return;
        }
        const disconnectExpired = () => {
            socket.emit("session_expired");
            socket.disconnect(true);
        };
        const expiry = setTimeout(disconnectExpired, sessionExpiresAt - Date.now());
        expiry.unref();
        socket.once("disconnect", () => clearTimeout(expiry));
        socket.use((_packet, next) => {
            if (expired()) {
                disconnectExpired();
                next(new Error("Session expired"));
                return;
            }
            next();
        });
        registerHandlers(io, socket);
    });
};
