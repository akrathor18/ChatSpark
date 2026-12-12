import jwt from "jsonwebtoken";
import { AppError } from "./AppError.js";

export function validTransitionId(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function requireTransitionId(value: unknown) {
    if (!validTransitionId(value)) throw new AppError("Invalid credential transition", 400);
    return value;
}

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
    if (typeof decoded.exp !== "number" || !Number.isFinite(decoded.exp) || !validTransitionId(decoded.jti) || !validTransitionId(decoded.transitionId)) {
        throw new AppError("Invalid token.", 403, "AUTH_INVALID");
    }
    return { id: decoded.id.toLowerCase(), issuance: decoded.jti, transitionId: decoded.transitionId, expiresAt: decoded.exp * 1000 };
}
