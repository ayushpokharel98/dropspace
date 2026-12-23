import { useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { isAxiosError } from "axios";
import { useForm, useWatch } from "react-hook-form";
import { AuthHeader } from "../components/auth/AuthHeader";
import { FormError } from "../components/auth/FormError";
import { PasswordField } from "../components/PasswordField";
import { PasswordStrength } from "../components/auth/PasswordStrength";
import { Button } from "../components/Button";
import type { ResetPasswordValues } from "../../types/Auth";
import { confirmResetPassword } from "../../services/AuthService";

const ResetPassword = () => {
  const navigate = useNavigate();
  const location = useLocation();

  // Read token synchronously from URL hash so we don't redirect before useEffect fires.
  const [token] = useState<string>(() => {
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
    return hashParams.get("token") ?? "";
  });

  useEffect(() => {
    if (location.hash) {
      window.history.replaceState(null, "", location.pathname + location.search);
    }
  }, [location.hash, location.pathname, location.search]);

  const {
    handleSubmit,
    register,
    setError,
    control,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordValues>({
    defaultValues: {
      new_password: "",
    },
  });

  const new_password = useWatch({ control, name: "new_password", defaultValue: "" });

  const onSubmit = async (values: ResetPasswordValues) => {
    if (!token) {
      setError("root", {
        message: "Your password reset link is invalid or has expired.",
      });
      return;
    }

    try {
      const response = await confirmResetPassword({
        token,
        new_password: values.new_password,
      });

      navigate("/login", {
        replace: true,
        state: { success: response.detail },
      });
    } catch (err: unknown) {
      if (isAxiosError(err)) {
        const data = err.response?.data;

        if (!data) {
          setError("root", {
            message: "Something went wrong. Please try again later!",
          });
          return;
        }

        if (data.detail) {
          navigate("/login", {
            replace: true,
            state: { error: data.detail },
          });
          return;
        }

        if (data.token?.length > 0) {
          navigate("/login", {
            replace: true,
            state: { error: data.token[0] },
          });
          return;
        }

        if (data.new_password?.length > 0) {
          setError("new_password", {
            type: "server",
            message: data.new_password[0],
          });
          return;
        }

        navigate("/login", {
          replace: true,
          state: {
            error:
              "We can't complete this process right now. Please try again later!",
          },
        });
        return;
      }

      setError("root", {
        message:
          "We can't complete this process right now. Please try again later!",
      });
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
    <Navigate to="/login" replace />
  );
};

export default ResetPassword;
