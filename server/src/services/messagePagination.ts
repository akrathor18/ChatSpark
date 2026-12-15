import { Types } from "mongoose";
import { AppError } from "../utils/AppError.js";

export type MessageBoundary = { createdAt: Date; id: Types.ObjectId };
export type MessagePagination =
  | { mode: "legacy"; limit: number; before?: Date }
  | { mode: "cursor"; limit: number; before?: MessageBoundary };

const cursorError = () => new AppError("Invalid message history cursor", 400, "INVALID_MESSAGE_CURSOR");
const modeError = () => new AppError("Invalid message history pagination mode", 400, "INVALID_MESSAGE_PAGINATION");
const limitError = () => new AppError("Message history limit must be an integer from 1 to 50", 400, "INVALID_MESSAGE_LIMIT");

export function parseMessagePagination(query: Record<string, unknown>): MessagePagination {
  for (const key of Object.keys(query)) {
    if (key.startsWith("pagination[")) throw modeError();
    if (key.startsWith("limit[")) throw limitError();
    if (/^(before|beforeId|beforeCreatedAt)\[/.test(key)) throw cursorError();
  }
  const { pagination, limit, before, beforeCreatedAt, beforeId } = query;
  if (pagination !== undefined && pagination !== "cursor") throw modeError();
  if (limit !== undefined && (typeof limit !== "string" || limit.length > 2)) throw limitError();
  const pageSize = limit === undefined ? 20 : Number(limit);
  if (limit !== undefined && (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50 ||
      String(pageSize) !== limit)) throw limitError();
  if (pagination === "cursor") {
    if (before !== undefined) throw cursorError();
    if (beforeCreatedAt === undefined && beforeId === undefined) return { mode: "cursor", limit: pageSize };
    if (typeof beforeCreatedAt !== "string" || beforeCreatedAt.length !== 24 ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(beforeCreatedAt) ||
        typeof beforeId !== "string" || beforeId.length !== 24 || !/^[a-f0-9]{24}$/i.test(beforeId)) throw cursorError();
    const date = new Date(beforeCreatedAt);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== beforeCreatedAt) throw cursorError();
    return { mode: "cursor", limit: pageSize, before: { createdAt: date, id: new Types.ObjectId(beforeId) } };
  }
  if (beforeCreatedAt !== undefined || beforeId !== undefined) throw cursorError();
  if (before === undefined) return { mode: "legacy", limit: pageSize };
  if (typeof before !== "string" || before !== before.trim() || before.length > 64 ||
      !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(before)) throw cursorError();
  const date = new Date(before);
  const calendarDate = new Date(before.slice(0, 10) + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(calendarDate.getTime()) ||
      calendarDate.toISOString().slice(0, 10) !== before.slice(0, 10)) throw cursorError();
  return { mode: "legacy", limit: pageSize, before: date };
}
