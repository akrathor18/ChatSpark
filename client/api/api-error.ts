import axios, { AxiosError } from "axios";

export type ApiErrorKind =
    | "network"
    | "timeout"
    | "cancelled"
    | "authentication"
    | "forbidden"
    | "validation"
    | "rate-limit"
    | "server"
    | "http"
    | "unknown";

interface ApiErrorDetails {
    readonly kind: ApiErrorKind;
    readonly message: string;
    readonly status?: number;
    readonly backendCode?: string;
    readonly retryAfterMs?: number;
    readonly transient: boolean;
}

export class ApiError extends Error implements ApiErrorDetails {
    readonly kind: ApiErrorKind;
    readonly status?: number;
    readonly backendCode?: string;
    readonly retryAfterMs?: number;
    readonly transient: boolean;

    constructor(details: ApiErrorDetails) {
        super(details.message);
        this.name = "ApiError";
        this.kind = details.kind;
        this.status = details.status;
        this.backendCode = details.backendCode;
        this.retryAfterMs = details.retryAfterMs;
        this.transient = details.transient;
    }
}

const DEFAULT_MESSAGE = "Something went wrong";
const MAX_RETRY_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const NETWORK_CODES = new Set([
    AxiosError.ERR_NETWORK, "ECONNREFUSED", "ECONNRESET", "ENETUNREACH",
    "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN", "EPIPE",
]);

export function isApiError(error: unknown): error is ApiError {
    return error instanceof ApiError;
}

function nonEmptyString(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value : undefined;
}

export function getApiErrorMessage(error: unknown, fallback = DEFAULT_MESSAGE): string {
    return nonEmptyString(error instanceof Error ? error.message : error) ?? fallback;
}

function boundedDelay(milliseconds: number): number | undefined {
    return Number.isFinite(milliseconds) && milliseconds >= 0 && milliseconds <= MAX_RETRY_AFTER_MS
        ? milliseconds
        : undefined;
}

export function parseRetryAfter(header: unknown, bodySeconds?: unknown): number | undefined {
    if (typeof header === "string" || typeof header === "number") {
        const value = String(header).trim();
        if (/^\d+$/.test(value)) {
            const delay = boundedDelay(Number(value) * 1000);
            if (delay !== undefined) return delay;
        } else {
            const timestamp = Date.parse(value);
            // Require a canonical HTTP-date so permissive Date.parse inputs cannot become retry dates.
            if (Number.isFinite(timestamp) && new Date(timestamp).toUTCString() === value) {
                const delay = boundedDelay(timestamp - Date.now());
                if (delay !== undefined) return delay;
            }
        }
    }
    return typeof bodySeconds === "number" ? boundedDelay(bodySeconds * 1000) : undefined;
}

function classifyHttp(status: number): ApiErrorKind {
    switch (status) {
        case 400:
        case 422:
            return "validation";
        case 401:
            return "authentication";
        case 403:
            return "forbidden";
        case 429:
            return "rate-limit";
        default:
            return status >= 500 && status < 600 ? "server" : "http";
    }
}

export function normalizeApiError(error: unknown): ApiError {
    if (isApiError(error)) return error;

    const message = getApiErrorMessage(error);
    if (axios.isCancel(error)) {
        return new ApiError({ kind: "cancelled", message, transient: false });
    }
    if (!axios.isAxiosError<unknown, unknown>(error)) {
        return new ApiError({ kind: "unknown", message, transient: false });
    }

    const response = error.response;
    if (response) {
        const { status, data, headers } = response;
        const body = typeof data === "object" && data !== null ? data as Record<string, unknown> : {};
        const kind = classifyHttp(status);
        const retryAfterHeader = Object.entries(headers ?? {}).find(
            ([name]) => name.toLowerCase() === "retry-after",
        )?.[1];
        return new ApiError({
            kind,
            status,
            message: nonEmptyString(body.error) ?? nonEmptyString(body.message) ?? message,
            backendCode: nonEmptyString(body.code),
            retryAfterMs: parseRetryAfter(retryAfterHeader, body.retryAfter),
            transient: kind === "rate-limit" || status === 408 ||
                (kind === "server" && status !== 501 && status !== 505),
        });
    }

    const { code } = error;
    if (code === AxiosError.ERR_CANCELED ||
        (code === AxiosError.ECONNABORTED && error.message === "Request aborted")) {
        return new ApiError({ kind: "cancelled", message, transient: false });
    }
    if (code === AxiosError.ECONNABORTED || code === AxiosError.ETIMEDOUT) {
        return new ApiError({ kind: "timeout", message, transient: true });
    }
    if (code ? NETWORK_CODES.has(code) : Boolean(error.request)) {
        return new ApiError({ kind: "network", message, transient: true });
    }
    return new ApiError({ kind: "unknown", message, transient: false });
}
