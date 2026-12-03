"use client";

import { useEffect } from "react";
import { useProfileStore } from "../store/useProfileStore";

export function useUsernameAvailability(username: string, enabled: boolean) {
    const { checkUsername, usernameCheckValue, isCheckingUsername, usernameAvailable, usernameMessage } = useProfileStore();
    const candidate = enabled && /^[a-z0-9](?!.*__)[a-z0-9_]{1,18}[a-z0-9]$/.test(username) ? username : "";

    useEffect(() => {
        void checkUsername("");
        if (!candidate) return;

        const controller = new AbortController();
        const timer = setTimeout(() => void checkUsername(candidate, controller.signal), 500);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [candidate, checkUsername]);

    const matches = candidate !== "" && usernameCheckValue === candidate;
    return {
        isCheckingUsername: matches && isCheckingUsername,
        usernameAvailable: matches ? usernameAvailable : null,
        usernameMessage: matches ? usernameMessage : null,
    };
}
