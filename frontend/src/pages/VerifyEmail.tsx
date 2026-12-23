import { Loader } from "lucide-react";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { confirmMailVerification } from "../../services/AuthService";
import { useAuth } from "../contexts/AuthContext";

export const VerifyEmail = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { isAuthenticated, isLoading } = useAuth();
  const verificationStarted = useRef(false);

  useEffect(() => {
    if (isLoading || verificationStarted.current) return;

    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const extractedToken = hashParams.get("token");
    const destination = isAuthenticated ? "/profile" : "/login";

    if (!extractedToken) {
      navigate(destination, { replace: true });
      return;
    }

    verificationStarted.current = true;
    const validateToken = async () => {
      try {
        await confirmMailVerification(extractedToken);
        if (typeof BroadcastChannel !== "undefined") {
          const channel = new BroadcastChannel("dropspace-auth");
          channel.postMessage({ type: "EMAIL_VERIFIED" });
          channel.close();
        }
        navigate(destination, {
          replace: true,
          state: { success: "Your email has been verified successfully!" },
        });
      } catch {
        navigate(destination, {
          replace: true,
          state: { error: "Invalid or expired verification link!" },
        });
      }
    };
    void validateToken();
  }, [isAuthenticated, isLoading, location.hash, navigate]);

  return (
    <div className="flex h-screen w-full items-center justify-center">
      <Loader className="animate-spin" />
    </div>
  );
};
