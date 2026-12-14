import api from "@/api/axios";
import { ApiError } from "@/api/api-error";
import { isCurrentSession, type SessionScope } from "./session";

export async function requestSocketTicket(scope: SessionScope, signal: AbortSignal) {
    if (!isCurrentSession(scope) || signal.aborted) {
        throw new ApiError({ kind: "cancelled", message: "Socket attempt cancelled", transient: false });
    }
    const { ticket } = await api.post<unknown, { ticket: string }>("/auth/socket-ticket", undefined, {
        sessionScope: scope, signal,
    });
    if (!isCurrentSession(scope) || signal.aborted) {
        throw new ApiError({ kind: "cancelled", message: "Socket attempt cancelled", transient: false });
    }
    if (typeof ticket !== "string" || !ticket) throw new Error("Invalid socket ticket response");
    return ticket;
}
