import api from "@/api/axios";

export function socketAuthentication(callback: (payload: { ticket?: string }) => void) {
    void api.post<unknown, { ticket: string }>("/auth/socket-ticket")
        .then(({ ticket }) => callback({ ticket }), () => callback({}));
}
