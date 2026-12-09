import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type {
  AuthContextType,
  LoginFormValues,
  UserDetail,
} from "../../types/Auth";
import { refreshAccessToken } from "../../services/api";
import {
  getCurrentUser,
  loginUser,
  logoutUser,
} from "../../services/AuthService";

export const AuthContext = createContext<AuthContextType | undefined>(
  undefined,
);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<UserDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    async function restoreSession() {
      try {
        const token = await refreshAccessToken();
        setUser(token ? await getCurrentUser() : null);
      } catch {
        setUser(null);
      } finally {
        setIsLoading(false);
      }
    }
    void restoreSession();
  }, []);

  useEffect(() => {
    const channel = new BroadcastChannel("dropspace-auth");
    channel.onmessage = async (event) => {
      if (event.data?.type !== "EMAIL_VERIFIED") return;
      try {
        await refreshAccessToken();
        const updatedUser = await getCurrentUser();
        setUser(updatedUser);
      } catch (error) {
        console.error("Failed to synchronize user: ", error);
      }
    };

    return () => {
      channel.close();
    };
  }, []);

  const login = async (credentials: LoginFormValues) => {
    await loginUser(credentials);
    setUser(await getCurrentUser());
  };
  const logout = async () => {
    try {
      await logoutUser();
    } finally {
      setUser(null);
    }
  };

  const value: AuthContextType = {
    user,
    isAuthenticated: Boolean(user),
    isLoading,
    login,
    logout,
    updateUser: setUser,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
};
