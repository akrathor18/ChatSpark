import type { RequestHandler } from "express";
import { requireExistingAccount } from "../services/accountAuthentication.service.js";
import { AppError } from "../utils/AppError.js";
import { verifyAccountToken } from "../utils/accountToken.js";

const authMiddleware: RequestHandler = async (req, res, next) => {
    try {
        const session = verifyAccountToken(req.cookies?.token);
        await requireExistingAccount(session.id);
        Object.assign(req, { user: { id: session.id }, sessionExpiresAt: session.expiresAt });
    } catch (error) {
        if (error instanceof AppError) {
            res.status(error.statusCode).json({
                message: error.message,
                ...(error.message === "Session expired. Please login again." && { expired: true }),
            });
        } else {
            console.error("Account authentication lookup failed");
            res.status(503).json({ message: "Authentication service unavailable" });
        }
        return;
    }

    next();
};

export default authMiddleware;
