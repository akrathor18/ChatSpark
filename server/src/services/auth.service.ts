import { requireTransitionId } from "../utils/accountToken.js";
import { AppError } from "../utils/AppError.js";
import { User } from "../models/user.model.js";
import { generateToken } from "../utils/jwt.js";
import crypto from "crypto";
import { sendResetEmail } from "../utils/mail.js";
export const registerUser = async (
    email: string,
    password: string,
    name: string,
    transitionId: string
) => {
    const normalizedEmail = email.trim().toLowerCase();
    const existingUser = await findAccountByEmail(normalizedEmail);

    if (existingUser) {
        throw new AppError("Email already in use", 400);
    }

    let user;
    try {
        user = await User.create({ email: normalizedEmail, password, name, provider: "local" });
    } catch (error) {
        if (isDuplicateKey(error)) throw new AppError("Email already in use", 400);
        throw error;
    }

    const token = generateToken(user._id.toString(), transitionId);

    return { user, token };
};

export const loginUser = async (email: string, password: string, transitionId: string) => {
    const user = await findCredentialAccount(email);

    if (!user) {
        throw new AppError("Invalid email or password", 400);
    }

    const isMatch = await user.comparePassword(password);

    if (!isMatch) {
        throw new AppError("Invalid email or password", 400);
    }

    const token = generateToken(user._id.toString(), transitionId);

    return { user, token };
};

function findAccountByEmail(email: string) {
    return User.findOne({ email }).collation({ locale: "en", strength: 2 });
}

async function findCredentialAccount(email: string) {
    const normalized = email.trim().toLowerCase();
    return await User.findOne({ email }) ??
        (normalized !== email ? await User.findOne({ email: normalized }) : null);
}

function isDuplicateKey(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
}

function parseOAuthIdentity(value: unknown) {
    if (typeof value !== "object" || value === null) {
        throw new AppError("Invalid OAuth identity", 400);
    }
    const { provider, providerAccountId, email, emailVerified, name, image } =
        value as Record<string, unknown>;
    if ((provider !== "google" && provider !== "github") ||
        typeof providerAccountId !== "string" ||
        !(provider === "github" ? /^[1-9][0-9]{0,254}$/ : /^[A-Za-z0-9_-]{1,255}$/).test(providerAccountId) ||
        typeof email !== "string" || email.length > 254 ||
        !/^[^\s@]+@[^\s@]+$/.test(email) || emailVerified !== true) {
        throw new AppError("Invalid OAuth identity", 400);
    }

    const displayName = typeof name === "string" ? name.trim().slice(0, 150) : "";
    const avatar = typeof image === "string" && image.startsWith("https://") && image.length <= 2048
        ? image
        : undefined;

    return { provider, providerAccountId, email: email.toLowerCase(), displayName, avatar };
}

export const oauthLoginService = async (input: unknown) => {
    const { provider, providerAccountId, email, displayName, avatar } = parseOAuthIdentity(input);
    const transitionId = requireTransitionId((input as Record<string, unknown>).transitionId);
    const binding = { provider, providerAccountId };
    let user = await User.findOne(binding);

    if (!user) {
        const conflict = (code: "EMAIL_CONFLICT" | "DUPLICATE_KEY_CONFLICT") =>
            new AppError("This sign-in could not be completed. Use your original sign-in method or contact support.", 409, code);
        if (await findAccountByEmail(email)) {
            // Another request may have completed enrollment after the first lookup.
            user = await User.findOne(binding);
            if (!user) throw conflict("EMAIL_CONFLICT");
            return { user, token: generateToken(user._id.toString(), transitionId) };
        }
        await User.init();
        try {
            user = await User.create({
                ...binding,
                email,
                name: displayName || email.split("@")[0],
                avatar,
            });
        } catch (error) {
            if (!isDuplicateKey(error)) throw error;
            // Concurrent enrollment of this verified identity can safely reuse the winner.
            user = await User.findOne(binding);
            if (!user) throw conflict("DUPLICATE_KEY_CONFLICT");
        }
    }

    return { user, token: generateToken(user._id.toString(), transitionId) };
};

export const forgotPasswordService = async (email: string) => {
    const user = await findCredentialAccount(email);

    // Don't reveal if user exists
    if (!user) return;

    const resetToken = crypto.randomBytes(32).toString("hex");

    const hashedToken = crypto
        .createHash("sha256")
        .update(resetToken)
        .digest("hex");

    user.resetPasswordToken = hashedToken;
    user.resetPasswordExpires = new Date(Date.now() + 15 * 60 * 1000);

    await user.save();

    const resetUrl = `${process.env.CLIENT_URL}/reset-password/${resetToken}`;

    await sendResetEmail(user.email, resetUrl).catch(() => console.error("Password reset delivery failed"));
};

export const resetPasswordService = async (
    token: string,
    newPassword: string
) => {
    const hashedToken = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");

    const user = await User.findOne({
        resetPasswordToken: hashedToken,
        resetPasswordExpires: { $gt: Date.now() },
    });

    if (!user) {
        throw new AppError("Invalid or expired token", 400);
    }

    user.password = newPassword; // make sure hashing middleware runs
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;

    await user.save();
};
