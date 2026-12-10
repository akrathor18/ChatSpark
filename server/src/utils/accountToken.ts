import jwt from "jsonwebtoken";
import { AppError } from "./AppError.js";

export function verifyAccountToken(token: unknown) {
    if (typeof token !== "string" || !token) throw new AppError("Unauthorized", 401, "AUTH_MISSING");

    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET as string);
    } catch (error) {
        if (error instanceof jwt.TokenExpiredError) {
            throw new AppError("Session expired. Please login again.", 401, "AUTH_EXPIRED");
        }
        if (error instanceof jwt.JsonWebTokenError) {
            throw new AppError("Invalid token.", 403, "AUTH_INVALID");
        }
        throw error;
    }

    if (typeof decoded !== "object" || typeof decoded.id !== "string" ||
        !/^[a-f0-9]{24}$/i.test(decoded.id)) {
        throw new AppError("Invalid token.", 403, "AUTH_INVALID");
    }
    if (typeof decoded.exp !== "number" || !Number.isFinite(decoded.exp)) {
        throw new AppError("Invalid token.", 403, "AUTH_INVALID");
    }
    return { id: decoded.id.toLowerCase(), expiresAt: decoded.exp * 1000 };
}
