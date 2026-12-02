import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";

const digest = (value: string) => createHash("sha256").update(value).digest();

export const requireOAuthExchangeCaller: RequestHandler = (req, res, next) => {
    const expected = process.env.OAUTH_EXCHANGE_SECRET;
    const supplied = req.get("X-OAuth-Exchange-Secret");

    if (!expected || !/^[!-~]{32,}$/.test(expected) || !supplied ||
        !timingSafeEqual(digest(expected), digest(supplied))) {
        res.status(401).json({ message: "Unauthorized" });
        return;
    }

    next();
};
