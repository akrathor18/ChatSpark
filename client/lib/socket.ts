"use client";

import { endCurrentSession } from "./browser-session";
import { io, type Socket } from "socket.io-client";
import { socketAuthentication } from "./socket-authentication";
import { captureSession, isCurrentSession, setSocketDisposer, type SessionScope } from "./session";

let owned: { socket: Socket; scope: SessionScope } | undefined;
// https://chatspark-p2ik.onrender.com
export const getSocket = (scope = captureSession()) => {
    if (!scope || !isCurrentSession(scope)) return null;
    if (owned?.scope.generation === scope.generation) return owned.socket;

    const socket = io(process.env.NEXT_PUBLIC_SOCKET_URL || "http://localhost:5000/", {
        autoConnect: false,
        auth: callback => socketAuthentication(callback, scope),
    });
    socket.on("session_expired", () => {
        if (isCurrentSession(scope)) endCurrentSession("Your session expired. Sign in again to continue.");
    });
    owned = { socket, scope };
    setSocketDisposer(() => {
        owned = undefined;
        socket.removeAllListeners();
        socket.disconnect();
        socket.sendBuffer.length = 0;
        socket.receiveBuffer.length = 0;
    });
    return socket;
};
