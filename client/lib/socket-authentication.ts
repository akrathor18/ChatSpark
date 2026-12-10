import api from "@/api/axios";
import { captureSession, isCurrentSession, type SessionScope } from "./session";

export function socketAuthentication(callback: (payload: { ticket?: string }) => void, scope: SessionScope | null = captureSession()) {
    if (!scope || !isCurrentSession(scope)) return;
    void api.post<unknown, { ticket: string }>("/auth/socket-ticket", undefined, { sessionScope: scope })
        .then(
            ({ ticket }) => { if (isCurrentSession(scope)) callback({ ticket }); },
            () => { if (isCurrentSession(scope)) callback({}); },
        );
}
