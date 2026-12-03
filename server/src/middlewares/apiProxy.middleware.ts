import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { RequestHandler } from "express";

const hash = (value: string) => createHash("sha256").update(value).digest();

export const requireApiProxy: RequestHandler = (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const expected = process.env.API_PROXY_SECRET;
    const supplied = req.get("X-ChatSpark-Proxy");
    if (!expected || !/^[!-~]{32,}$/.test(expected) || !supplied ||
        !timingSafeEqual(hash(expected), hash(supplied))) {
        res.set("X-ChatSpark-Proxy-Rejected", "1");
        res.status(401).json({ message: "Unauthorized" });
        return;
    }
    const clientIp = req.get("X-ChatSpark-Client-IP");
    if (!clientIp || !isIP(clientIp)) {
        res.status(400).json({ message: "Invalid gateway client address" });
        return;
    }
    // Replace Express's proxy-facing address only after authenticating the gateway.
    Object.defineProperty(req, "ip", { value: clientIp });
    next();
};
