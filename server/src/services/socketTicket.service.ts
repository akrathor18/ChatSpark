import { createHash, randomBytes } from "node:crypto";
import { SocketTicket } from "../models/socketTicket.model.js";
import { AppError } from "../utils/AppError.js";

const digest = (ticket: string) => createHash("sha256").update(ticket).digest("hex");

export function socketOriginAllowed(origin: unknown): origin is string {
    return typeof origin === "string" && origin === process.env.CLIENT_URL;
}

export async function issueSocketTicket(userId: string, sessionExpiresAt: number, origin: unknown) {
    if (!socketOriginAllowed(origin)) throw new AppError("Unauthorized", 403);
    const now = Date.now();
    const expiry = Math.min(now + 30_000, sessionExpiresAt);
    if (!Number.isFinite(expiry) || expiry <= now) throw new AppError("Unauthorized", 401);
    await SocketTicket.init();
    const ticket = randomBytes(32).toString("base64url");
    await SocketTicket.create({ hash: digest(ticket), userId, origin, expiresAt: new Date(expiry), sessionExpiresAt: new Date(sessionExpiresAt) });
    return ticket;
}

export async function redeemSocketTicket(ticket: unknown, origin: unknown) {
    if (typeof ticket !== "string" || !/^[\w-]{43}$/.test(ticket) || !socketOriginAllowed(origin)) {
        throw new AppError("Unauthorized", 401);
    }
    const now = new Date();
    const record = await SocketTicket.findOneAndDelete({
        hash: digest(ticket), origin, expiresAt: { $gt: now }, sessionExpiresAt: { $gt: now },
    });
    if (!record || !record.sessionExpiresAt || record.sessionExpiresAt.getTime() <= Date.now()) throw new AppError("Unauthorized", 401);
    return { userId: record.userId.toString(), sessionExpiresAt: record.sessionExpiresAt.getTime() };
}
