import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { AuthContextType, LoginFormValues, UserDetail } from "../../types/Auth";
import {refreshAccessToken } from "../../services/api";
import { getCurrentUser, loginUser, logoutUser } from "../../services/AuthService";

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
    const [user, setUser] = useState<UserDetail | null>(null);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        async function restoreSession() {
            try {
                const token = await refreshAccessToken();
                if (token) {
                    const currentUser = await getCurrentUser();
                    setUser(currentUser);
                } else {
                    setUser(null);
                }
            } finally {
                setIsLoading(false);
            }
        }

        restoreSession();
    }, []);

    const login = async (credentials: LoginFormValues) => {
        try {
            await loginUser(credentials);

            const currentUser = await getCurrentUser();
            setUser(currentUser);
        } catch{
            setUser(null);
        }
    }

    const logout = async () => {
        try {
            await logoutUser();
        } finally {
            setUser(null);
        }
    }

    const value: AuthContextType = {
        user,
        isAuthenticated: Boolean(user),
        isLoading,
        login,
        logout
    };

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    )
}

export const useAuth = () => {
    const context = useContext(AuthContext);

    if (!context) {
        throw new Error(
            "useAuth must be used within an AuthProvider"
        )
    }

    return context;
}