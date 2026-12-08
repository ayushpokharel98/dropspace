import { Loader } from "lucide-react";
import { useEffect } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { confirmMailVerification } from "../../services/AuthService";

export const VerifyEmail = () => {
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const extractedToken: string | null = hashParams.get("token");
    if (!extractedToken) {
      navigate("/profile", {
        replace: true,
      });
    }
    const validateToken = async () => {
      try {
        await confirmMailVerification(extractedToken as string);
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
  }, []);
  return (
    <div className="w-full h-screen flex justify-center items-center-safe">
      <Loader className="animate-spin" />
    </div>
  );
};
