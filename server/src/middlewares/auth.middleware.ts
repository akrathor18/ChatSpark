import type { RequestHandler } from "express";
import { requireExistingAccount } from "../services/accountAuthentication.service.js";
import { AppError } from "../utils/AppError.js";
import { verifyAccountToken } from "../utils/accountToken.js";

const authenticate = (requireExpectedAccount: boolean): RequestHandler => async (req, res, next) => {
    try {
        const session = verifyAccountToken(req.cookies?.token);
        await requireExistingAccount(session.id);
        if (requireExpectedAccount) {
            const expected = req.get("X-ChatSpark-Expected-Account");
            if (!expected || !/^[a-f0-9]{24}$/i.test(expected)) {
                throw new AppError("Expected account is required", 400, "EXPECTED_ACCOUNT_REQUIRED");
            }
            if (expected.toLowerCase() !== session.id) {
                throw new AppError("The active account changed", 409, "ACCOUNT_MISMATCH");
            }
            if (req.get("X-ChatSpark-Expected-Issuance") !== session.issuance) {
                throw new AppError("The credential session changed", 409, "ISSUANCE_MISMATCH");
            }
        }
        res.locals.sessionIdentity = { issuance: session.issuance, transitionId: session.transitionId };
        Object.assign(req, { user: { id: session.id }, sessionExpiresAt: session.expiresAt });
    } catch (error) {
        if (error instanceof AppError) {
            res.status(error.statusCode).json({
                message: error.message,
                ...(error.code && { code: error.code }),
                ...(error.message === "Session expired. Please login again." && { expired: true }),
            });
        } else {
            console.error("Account authentication lookup failed");
            res.status(503).json({ message: "Authentication service unavailable", code: "AUTH_UNAVAILABLE" });
        }
        return;
    }

    next();
};

export const verifySessionIdentity = authenticate(false);
export default authenticate(true);
