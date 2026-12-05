import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { AuthHeader } from "../components/auth/AuthHeader";
import { FormError } from "../components/auth/FormError";
import { useForm } from "react-hook-form";
import type { ResetPasswordValues } from "../../types/Auth";
import { PasswordField } from "../components/PasswordField";
import { PasswordStrength } from "../components/auth/PasswordStrength";
import { Button } from "../components/Button";
import { confirmResetPassword } from "../../services/AuthService";
import { isAxiosError } from "axios";

const ResetPassword = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    const extractedToken = hashParams.get("token");

    if (extractedToken) {
      setToken(extractedToken);
      navigate(location.pathname, { replace: true });
    }
  }, [location, navigate]);
  const {
    handleSubmit,
    register,
    setError,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordValues>({
    defaultValues: { token: token, new_password: "" },
  });
  const new_password = watch("new_password");

  const onSubmit = async (values: ResetPasswordValues) => {
    try {
      const response = await confirmResetPassword(values);
      navigate("/login", {replace: true, state:{"detail":response.detail}});
    } catch (err:unknown) {
        if(isAxiosError(err)){
            console.log(err.response?.data);
        }else{
            setError("root", {
              message:
                "We can't send the verification links right now, please try again later!",
            });
        }
    }
  };

  return token ? (
    <div className="w-88 max-w-full space-y-6 p-2 sm:w-104 sm:p-4">
      <AuthHeader title="Reset your password" subtitle="" />
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <FormError message={errors.root?.message} />
        <div className="space-y-2">
          <PasswordField
            label="New Password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            error={errors.new_password?.message}
            {...register("new_password", {
              required: "Create a password",
              minLength: {
                value: 8,
                message: "Password must be at least 8 characters",
              },
            })}
          />
          <PasswordStrength password={new_password} />
        </div>
        <Button type="submit" loading={isSubmitting}>
          {isSubmitting ? "Resetting..." : "Reset Password"}
        </Button>
      </form>
    </div>
  ) : (
    <Navigate to={"/"} replace />
  );
};

export default ResetPassword;
