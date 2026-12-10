import api from "@/api/axios";


export const login = async (email: string, password: string) => {
    return api.post("/auth/login", { email, password });
}

export const register = async (name: string, email: string, password: string) => {
    return api.post("/auth/register", { name, email, password });
}

    export const logout = async (credentialAccount?: string) => {
        return api.post("/auth/logout", undefined, { credentialAccount });
    }

export const forgotPassword = async (email: string) => {
    return api.post("/auth/forgot-password", { email });
};

export const resetPassword = async (token: string, password: string) => {
    return api.post(`/auth/reset-password/${token}`, { password });
};