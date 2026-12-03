import axios from "axios";
import { normalizeApiError } from "./api-error";

const api = axios.create({
    baseURL: "/api/gateway",
    withCredentials: true,
    timeout: 10000,
});

// Use Axios's async chain so pre-dispatch cancellation reaches the response interceptor.
api.interceptors.request.use(config => {
        if (config.method && !["get", "head", "options"].includes(config.method.toLowerCase())) {
            config.headers.set("X-ChatSpark-Request", "1");
        }
        return config;
});

api.interceptors.response.use(
    (response) => response.data,
    (error: unknown) => {
        const failure = normalizeApiError(error);
        if (failure.status === 401) {
            if (typeof window !== "undefined") {
                window.location.href = "/sign-in";
            }
        }
        return Promise.reject(failure);
    }
);

export default api;