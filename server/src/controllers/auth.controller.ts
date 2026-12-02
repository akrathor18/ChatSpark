import { AppError } from "../utils/AppError.js";
import { toAccountDto } from "../utils/userDto.js";
import * as authServices from "../services/auth.service.js";
import type { Request, Response } from "express";

import type { CookieOptions } from "express";

const cookieOptions: CookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite:
        process.env.NODE_ENV === "production"
            ? "none"
            : "lax",
    maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
};

export const register = async (req: Request, res: Response) => {
    try {
        const { email, password, name } = req.body;

        const { user, token } = await authServices.registerUser(
            email,
            password,
            name
        );

        res.cookie("token", token, cookieOptions);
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

        const { user, token } = await authServices.loginUser(email, password);

        res.cookie("token", token, cookieOptions);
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

        res.cookie("token", token, cookieOptions);
        res.status(200).json({ user: toAccountDto(user), token });
    } catch (error: unknown) {
        if (error instanceof AppError) {
            res.status(error.statusCode).json({ message: error.message });
            return;
        }
        console.error("OAuth exchange processing failed");
        res.status(500).json({ message: "OAuth sign-in could not be completed" });
    }
};

export const logout = (req: Request, res: Response) => {
    res.clearCookie("token", cookieOptions);
    res.status(200).json({ message: "Logged out successfully" });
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

export const setOAuthCookie = (req: Request, res: Response) => {
    const token = req.query.token as string;
    const redirectUrl = req.query.redirect as string || "https://chatspark-dev.vercel.app/chat";

    if (!token) {
        res.status(400).send("No token provided");
        return;
    }

    res.cookie("token", token, cookieOptions);
    res.redirect(redirectUrl);
};