import { User } from "../models/user.model.js";
import { AppError } from "../utils/AppError.js";

export async function requireExistingAccount(userId: string): Promise<void> {
    const account = await User.exists({ _id: userId });
    if (!account) throw new AppError("Unauthorized", 401, "AUTH_ACCOUNT_DELETED");
}
