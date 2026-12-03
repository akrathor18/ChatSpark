import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { RequestHandler } from "express";

const digest = (value: string) => createHash("sha256").update(value).digest();

export const requireOAuthExchangeCaller: RequestHandler = (req, res, next) => {
    res.setHeader("Cache-Control", "private, no-store");
    const expected = process.env.OAUTH_EXCHANGE_SECRET;
    const supplied = req.get("X-OAuth-Exchange-Secret");

    if (!expected || !/^[!-~]{32,}$/.test(expected) || !supplied ||
        !timingSafeEqual(digest(expected), digest(supplied))) {
        res.status(401).json({ message: "Unauthorized" });
        return;
    }

    const clientIp = req.get("X-ChatSpark-Client-IP");
    if (!clientIp || !isIP(clientIp)) {
        res.status(400).json({ message: "Invalid exchange client address" });
        return;
    }
    Object.defineProperty(req, "ip", { value: clientIp });
    next();
};
