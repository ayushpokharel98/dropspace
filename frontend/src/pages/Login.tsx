import { useEffect } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useForm } from "react-hook-form";
import { Mail } from "lucide-react";

import { AuthHeader } from "../components/auth/AuthHeader";
import { AuthSwitchLink } from "../components/auth/AuthSwitchLink";
import { Divider } from "../components/auth/Divider";
import { FormError } from "../components/auth/FormError";
import { SocialAuthButtons } from "../components/auth/SocialAuthButtons";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { PasswordField } from "../components/PasswordField";
import { TextField } from "../components/TextField";

import type { LoginFormValues } from "../../types/Auth";
import type { ToastType } from "../../types/Toast";
import type { LocationStateType } from "../../types/Normal";

import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";

export const Login = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { show } = useToast();
  const { login } = useAuth();

  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({
    defaultValues: {
      email: "",
      password: "",
      remember: true,
    },
  });

  useEffect(() => {
    const state = location.state as LocationStateType | null;

    if (!state) return;

    const toastEntry = Object.entries(state).find(
      ([key, value]) =>
        ["success", "error"].includes(key) && typeof value === "string",
    );

    if (!toastEntry) return;

    const [type, message] = toastEntry;

    show(type as ToastType, message);

    navigate(location.pathname + location.search, {
      replace: true,
      state: null,
    });
  }, [location.state, location.pathname, location.search, navigate, show]);

  const onSubmit = async (values: LoginFormValues) => {
    clearErrors("root");

    try {
      await login(values);

      navigate("/", { replace: true });
    } catch {
      setError("root", {
        type: "server",
        message: "Incorrect email or password. Try again.",
      });
    }
  };

  return (
    <div className="w-88 max-w-full space-y-6 p-2 sm:w-104 sm:p-4">
      <AuthHeader
        title="Welcome back"
        subtitle="Log in to access your files."
      />

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <FormError message={errors.root?.message} />

        <TextField
          label="Email"
          type="email"
          autoComplete="email"
          placeholder="you@company.com"
          icon={<Mail className="size-4" />}
          error={errors.email?.message}
          {...register("email", {
            required: "Enter your email address",
            pattern: {
              value: /^\S+@\S+\.\S+$/,
              message: "Enter a valid email address",
            },
          })}
        />

        <PasswordField
          label="Password"
          autoComplete="current-password"
          placeholder="Enter your password"
          error={errors.password?.message}
          {...register("password", {
            required: "Enter your password",
          })}
        />

        <div className="flex items-center justify-between">
          <Checkbox label="Keep me logged in" {...register("remember")} />

          <Link
            to="/forgot-password"
            className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-950 dark:underline"
          >
            Forgot password?
          </Link>
        </div>

        <Button type="submit" loading={isSubmitting}>
          {isSubmitting ? "Logging in..." : "Log in"}
        </Button>
      </form>

      <Divider>or continue with</Divider>

      <SocialAuthButtons />

      <AuthSwitchLink
        prompt="New to DropSpace?"
        to="/signup"
        action="Create an account"
      />
    </div>
  );
};
