import api from "@/api/axios";


export const login = async (email: string, password: string, transitionId: string) => {
    return api.post("/auth/login", { email, password, transitionId });
}

export const register = async (name: string, email: string, password: string, transitionId: string) => {
    return api.post("/auth/register", { name, email, password, transitionId });
}

export const logout = async (credentialAccount: string, credentialIssuance: string) => {
        return api.post("/auth/logout", undefined, { credentialAccount, credentialIssuance });
    }

export const forgotPassword = async (email: string) => {
    return api.post("/auth/forgot-password", { email });
};

export const resetPassword = async (token: string, password: string) => {
    return api.post(`/auth/reset-password/${token}`, { password });
};