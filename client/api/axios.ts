import axios from "axios";
import { deleteCookie } from "cookies-next";
import { normalizeApiError } from "./api-error";

const api = axios.create({
    baseURL: process.env.NEXT_PUBLIC_API_URL,
    withCredentials: true,
    timeout: 10000,
});

// Use Axios's async chain so pre-dispatch cancellation reaches the response interceptor.
api.interceptors.request.use(config => config);

api.interceptors.response.use(
    (response) => response.data,
    (error: unknown) => {
        const failure = normalizeApiError(error);
        if (failure.status === 401) {
            deleteCookie("token");
            if (typeof window !== "undefined") {
                window.location.href = "/sign-in";
            }
        }
        return Promise.reject(failure);
    }
);

export default api;