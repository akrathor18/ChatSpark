import { requireTransitionId } from "../utils/accountToken.js";
import { AppError } from "../utils/AppError.js";
import { toAccountDto } from "../utils/userDto.js";
import * as authServices from "../services/auth.service.js";
import { retireOutboxSession } from "../services/outboxSession.service.js";
import type { Request, Response } from "express";

export const register = async (req: Request, res: Response) => {
    try {
        const { email, password, name } = req.body;

        const { user, token } = await authServices.registerUser(
            email,
            password,
            name, requireTransitionId(req.body.transitionId)
        );

        res.status(201).json({ user: toAccountDto(user), token });
    } catch (error: unknown) {
        res.status(400).json({
            message: error instanceof AppError ? error.message : "Registration failed",
        });
    }
};

export const login = async (req: Request, res: Response) => {
    try {
        const { email, password } = req.body;

        const { user, token } = await authServices.loginUser(email, password, requireTransitionId(req.body.transitionId));

        res.status(200).json({ user: toAccountDto(user), token });
    } catch (error: unknown) {
        res.status(400).json({
            message: error instanceof AppError ? error.message : "Login failed",
        });
    }
};

export const oauthLogin = async (req: Request, res: Response) => {
    try {
        const { user, token } = await authServices.oauthLoginService(req.body);

        res.status(200).json({ user: toAccountDto(user), token });
    } catch (error: unknown) {
        if (error instanceof AppError) {
            if (req.body?.provider === "google" && error.statusCode === 409 &&
                (error.code === "EMAIL_CONFLICT" || error.code === "DUPLICATE_KEY_CONFLICT")) {
                console.warn("OAuth exchange conflict", { provider: "google", code: error.code });
            }
            res.status(error.statusCode).json({ message: error.message });
            return;
        }
        console.error("OAuth exchange processing failed");
        res.status(500).json({ message: "OAuth sign-in could not be completed" });
    }
};

export const logout = async (req: Request, res: Response) => {
    try {
        const { issuance, transitionId } = res.locals.sessionIdentity;
        const { user, sessionExpiresAt } = req as Request & { user: { id: string }; sessionExpiresAt: number };
        await retireOutboxSession({ accountId: user.id, issuance, transitionId, expiresAt: sessionExpiresAt });
        res.status(200).json({ message: "Logged out successfully" });
    } catch {
        res.status(503).json({ message: "The server could not confirm sign-out" });
    }
};

export const forgotPassword = async (req: Request, res: Response) => {
    try {
        await authServices.forgotPasswordService(req.body.email);

        res.status(200).json({
            message: "If this email exists, a reset link has been sent",
        });
    } catch {
        console.error("Password reset email request failed");
        res.status(500).json({ error: "Something went wrong" });
    }
};

export const resetPassword = async (req: Request, res: Response) => {
    try {
        const { token } = req.params;
        const { password } = req.body;

        if (typeof token !== "string") {
            res.status(400).json({ error: "Invalid token" });
            return;
        }

        await authServices.resetPasswordService(token, password);

        res.status(200).json({
            message: "Password reset successful",
        });
    } catch (error) {
        if (!(error instanceof AppError)) console.error("Password reset failed");
        res.status(400).json({
            error: error instanceof AppError ? error.message : "Password reset failed",
        });
    }
};
