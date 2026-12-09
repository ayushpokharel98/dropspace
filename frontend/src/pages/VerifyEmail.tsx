import { Loader } from "lucide-react";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import { confirmMailVerification } from "../../services/AuthService";

export const VerifyEmail = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const verificationStarted = useRef(false);
  useEffect(() => {
    if (verificationStarted.current) return;

    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const extractedToken: string | null = hashParams.get("token");
    if (!extractedToken) {
      navigate("/profile", {
        replace: true,
      });
      return;
    }
    verificationStarted.current = true;
    const validateToken = async () => {
      try {
        await confirmMailVerification(extractedToken as string);
        const channel = new BroadcastChannel("dropspace-auth");
        channel.postMessage({
          type: "EMAIL_VERIFIED",
        });
        channel.close();
        navigate("/profile", {
          replace: true,
          state: { success: "You mail has been verified successfully!" },
        });
      } catch {
        navigate("/profile", {
          replace: true,
          state: { error: "Invalid/expired verification link!" },
        });
      }
    };
    validateToken();
  }, [location.hash, navigate]);
  return (
    <div className="w-full h-screen flex justify-center items-center-safe">
      <Loader className="animate-spin" />
    </div>
  );
};
