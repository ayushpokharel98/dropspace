import { Loader } from "lucide-react";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { confirmEmailChange } from "../../services/AuthService";
import { useAuth } from "../contexts/AuthContext";

export const ConfirmEmailChange = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, isLoading } = useAuth();
  const startedRef = useRef(false);

  useEffect(() => {
    if (isLoading || startedRef.current) return;

    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const extractedToken = hashParams.get("token");
    const destination = isAuthenticated ? "/profile" : "/login";

    if (!extractedToken) {
      navigate(destination, { replace: true });
      return;
    }

    startedRef.current = true;
    const run = async () => {
      try {
        await confirmEmailChange(extractedToken);
        if (typeof BroadcastChannel !== "undefined") {
          const channel = new BroadcastChannel("dropspace-auth");
          channel.postMessage({ type: "EMAIL_CHANGED" });
          channel.close();
        }
        navigate(destination, {
          replace: true,
          state: { success: "Your email address has been updated successfully!" },
        });
      } catch {
        navigate(destination, {
          replace: true,
          state: { error: "This email-change link is invalid or has expired." },
        });
      }
    };
    void run();
  }, [isAuthenticated, isLoading, location.hash, navigate]);

  return (
    <div className="flex h-screen w-full items-center justify-center">
      <Loader className="animate-spin" />
    </div>
  );
};

export default ConfirmEmailChange;
