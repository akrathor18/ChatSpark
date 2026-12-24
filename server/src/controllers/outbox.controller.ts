import type { Request, Response } from "express";
import { AppError } from "../utils/AppError.js";
import { provisionOutboxKey, type OutboxIdentity } from "../services/outboxSession.service.js";

export function outboxIdentity(req: Request, res: Response): OutboxIdentity {
    const { transitionId } = res.locals.sessionIdentity;
    if (req.get("X-ChatSpark-Expected-Transition") !== transitionId) {
        throw new AppError("The browser session changed", 409, "OUTBOX_TRANSITION_MISMATCH");
    }
    return authenticatedOutboxIdentity(req, res);
}

export function authenticatedOutboxIdentity(req: Request, res: Response): OutboxIdentity {
    const { issuance, transitionId } = res.locals.sessionIdentity;
    const { user, sessionExpiresAt } = req as Request & { user: { id: string }; sessionExpiresAt: number };
    return { accountId: user.id, issuance, transitionId, expiresAt: sessionExpiresAt };
}

export async function getOutboxKey(req: Request, res: Response) {
    res.set("Cache-Control", "private, no-store");
    try {
        res.json(await provisionOutboxKey(outboxIdentity(req, res)));
    } catch (error) {
        if (error instanceof AppError) {
            res.status(error.statusCode).json({ code: error.code, message: error.message });
            return;
        }
        res.status(503).json({ message: "Offline delivery is temporarily unavailable" });
    }
}
