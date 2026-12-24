import { endCurrentSession, permitsSocketWork } from "@/lib/browser-session";
import axios from "axios";
import { ApiError, normalizeApiError } from "./api-error";
import { captureSession, isCurrentSession, type SessionScope } from "@/lib/session";
import { observeApiResponse } from "@/lib/connectivity";

declare module "axios" {
    interface AxiosRequestConfig {
        sessionScope?: SessionScope;
        credentialAccount?: string;
        credentialIssuance?: string;
        connectivityStarted?: number;
    }
}

const instance = axios.create({ baseURL: "/api/gateway", withCredentials: true, timeout: 10000 });
const configPosition = new Map([["get", 1], ["delete", 1], ["head", 1], ["post", 2], ["put", 2], ["patch", 2]]);

const cancelled = () => new ApiError({ kind: "cancelled", message: "Request cancelled", transient: false });
const terminalCodes = new Set(["AUTH_MISSING", "AUTH_EXPIRED", "AUTH_INVALID", "AUTH_ACCOUNT_DELETED", "ACCOUNT_MISMATCH", "ISSUANCE_MISMATCH"]);

instance.interceptors.request.use(config => {
    if (config.method && !["get", "head", "options"].includes(config.method.toLowerCase())) {
        config.headers.set("X-ChatSpark-Request", "1");
    }
    const scope = config.sessionScope;
    if (scope && !isCurrentSession(scope)) throw cancelled();
    if (config.url === "/auth/outbox-key" || config.url === "/messages/outbox") {
        if (!scope || !permitsSocketWork(scope)) throw cancelled();
    }
    if (scope) config.connectivityStarted = performance.now();
    const expected = scope?.accountId ?? config.credentialAccount;
    const issuance = scope?.issuance ?? config.credentialIssuance;
    if (issuance) config.headers.set("X-ChatSpark-Expected-Issuance", issuance);
    if (expected) config.headers.set("X-ChatSpark-Expected-Account", expected);
    if (scope) config.signal = config.signal
        ? AbortSignal.any([scope.signal, config.signal as AbortSignal]) : scope.signal;
    return config;
});

instance.interceptors.response.use(
    response => {
        if (response.config.sessionScope && !isCurrentSession(response.config.sessionScope)) throw cancelled();
        observeApiResponse(response.config.sessionScope, response.config.connectivityStarted,
            response.status, response.headers["x-chatspark-upstream"] === "1");
        return response.data;
    },
    (error: unknown) => {
        const scope = axios.isAxiosError(error) ? error.config?.sessionScope : undefined;
        if (scope && !isCurrentSession(scope)) throw cancelled();
        const failure = normalizeApiError(error);
        if (failure.kind !== "cancelled" && axios.isAxiosError(error)) {
            observeApiResponse(scope, error.config?.connectivityStarted, error.response?.status,
                error.response?.headers["x-chatspark-upstream"] === "1");
        }
        if (scope && failure.backendCode && terminalCodes.has(failure.backendCode)) {
            endCurrentSession("Your session ended. Sign in again to continue.");
            throw cancelled();
        }
        throw failure;
    },
);

function isPrivatePath(url: string) {
    const path = url.split("?")[0];
    return /^\/(conversations|messages)(\/|$)/.test(path) ||
        (/^\/users\//.test(path) && !/^\/users\/(u\/|me$)/.test(path)) ||
        ["/auth/socket-ticket", "/auth/outbox-key"].includes(path);
}

// Capture at the public call boundary, before Axios runs any async interceptor.
const api = new Proxy(instance, {
    get(target, property, receiver) {
        const method = Reflect.get(target, property, receiver);
        const position = typeof property === "string" ? configPosition.get(property) : undefined;
        if (position === undefined) return method;
        return (...args: unknown[]) => {
            const config = args[position] as import("axios").AxiosRequestConfig | undefined;
            if (typeof args[0] === "string" && isPrivatePath(args[0]) && !config?.credentialAccount) {
                const scope = config?.sessionScope ?? captureSession();
                if (!isCurrentSession(scope)) return Promise.reject(cancelled());
                args[position] = { ...config, sessionScope: scope };
            }
            return Reflect.apply(method, target, args);
        };
    },
});

export default api;
