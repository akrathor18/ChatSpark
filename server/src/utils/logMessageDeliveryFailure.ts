import { mongo } from "mongoose";
import { AppError } from "./AppError.js";

export function logMessageDeliveryFailure(transport: "socket" | "http", error: unknown, committed: boolean) {
  const details = error instanceof AppError ? { status: error.statusCode, code: error.code } :
    error instanceof mongo.MongoServerError && typeof error.code === "number" ? { mongoCode: error.code } :
    { code: "UNEXPECTED_DELIVERY_ERROR" };
  // Driver messages and stacks can contain connection details or document fields.
  console.warn("Message delivery failed", { transport, committed, ...details });
}
