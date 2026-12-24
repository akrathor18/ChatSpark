import rateLimit from "express-rate-limit";
import authMiddleware from "../middlewares/auth.middleware.js";
import { AppError } from "../utils/AppError.js";
import { issueSocketTicket } from "../services/socketTicket.service.js";
import { getOutboxKey } from "../controllers/outbox.controller.js";
import { requireOAuthExchangeCaller } from "../middlewares/oauthExchange.middleware.js";
import { register, login, logout, oauthLogin, forgotPassword, resetPassword } from '../controllers/auth.controller.js';
import { Router } from "express";
import {
  loginLimiter,
  registerLimiter,
  passwordResetLimiter,
  oauthLimiter,
  generalApiLimiter,
} from '../middlewares/rateLimiter.middleware.js';

const router = Router();

router.post("/register",              registerLimiter,      register);
router.post("/login",                 loginLimiter,         login);
router.post("/logout", authMiddleware, logout);
router.post("/outbox-key", authMiddleware, rateLimit({
  windowMs: 60_000,
  limit: 12,
  keyGenerator: req => (req as typeof req & { user: { id: string } }).user.id,
  standardHeaders: true,
  legacyHeaders: false,
}), getOutboxKey);
router.post("/oauth",                 requireOAuthExchangeCaller, generalApiLimiter, oauthLimiter, oauthLogin);
router.post("/forgot-password",       passwordResetLimiter, forgotPassword);
router.post("/reset-password/:token", passwordResetLimiter, resetPassword);


router.post("/socket-ticket", authMiddleware, rateLimit({
    windowMs: 30_000,
    limit: 5,
    keyGenerator: req => (req as typeof req & { user: { id: string } }).user.id,
    standardHeaders: true,
    legacyHeaders: false,
    message: { message: "Too many socket connection attempts" },
}), async (req, res) => {
    const { user, sessionExpiresAt } = req as typeof req & {
        user: { id: string };
        sessionExpiresAt: number;
    };
    try {
        const ticket = await issueSocketTicket(user.id, sessionExpiresAt, req.get("X-ChatSpark-Origin"));
        res.status(201).json({ ticket });
    } catch (error) {
        if (error instanceof AppError) {
            res.status(error.statusCode).json({ message: error.message });
            return;
        }
        res.status(503).json({ message: "Socket authentication service unavailable" });
    }
});

export default router;
