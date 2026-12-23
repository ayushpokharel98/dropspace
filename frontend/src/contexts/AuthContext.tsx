/* eslint-disable react-refresh/only-export-components */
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
import {
  refreshAccessToken,
  subscribeToSessionExpired,
} from "../../services/api";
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
    let active = true;
    async function restoreSession() {
      try {
        const token = await refreshAccessToken();
        if (!active) return;
        setUser(token ? await getCurrentUser() : null);
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setIsLoading(false);
      }
    }
    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return subscribeToSessionExpired(() => {
      setUser(null);
    });
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("dropspace-auth");
    channel.onmessage = async (event) => {
      const msgType = event.data?.type;
      if (msgType === "LOGOUT") {
        setUser(null);
        return;
      }
      if (msgType !== "EMAIL_VERIFIED" && msgType !== "EMAIL_CHANGED") return;
      try {
        const token = await refreshAccessToken();
        if (token) {
          const updatedUser = await getCurrentUser();
          setUser(updatedUser);
        }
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
      if (typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel("dropspace-auth");
        channel.postMessage({ type: "LOGOUT" });
        channel.close();
      }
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
