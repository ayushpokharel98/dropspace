import { useForm } from "react-hook-form";
import { useNavigate } from "react-router";
import { Mail } from "lucide-react";
import { AuthHeader } from "../components/auth/AuthHeader";
import { FormError } from "../components/auth/FormError";
import { TextField } from "../components/TextField";
import { Button } from "../components/Button";
import { requestResetPassword } from "../../services/AuthService";
import type { ForgotPasswordValues } from "../../types/Auth";
import { isAxiosError } from "axios";

const ForgotPassword = () => {
  const navigate = useNavigate();
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordValues>({
    defaultValues: {
      email: "",
    },
  });

  const onSubmit = async (values: ForgotPasswordValues) => {
    clearErrors("root");

    try {
      const response = await requestResetPassword(values);

      navigate("/login", {
        replace: true,
        state: {
          success: response.detail,
        },
      });
    } catch (err: unknown) {
      if (isAxiosError(err)) {
        if (err.status === 429) {
          navigate("/login", {
            replace: true,
            state: { error: err.response?.data.detail },
          });
          return;
        }
        setError("root", {
          type: "server",
          message:
            "We can't send the password reset link right now. Please try again later.",
        });
        return;
      }
      setError("root", {
        type: "server",
        message:
          "We can't send the password reset link right now. Please try again later.",
      });
    }
  };

  return (
    <div className="w-88 max-w-full space-y-6 p-2 sm:w-104 sm:p-4">
      <AuthHeader
        title="Reset your password"
        subtitle="Enter your email address and we'll send you instructions to reset your password."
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

        <Button type="submit" loading={isSubmitting}>
          {isSubmitting ? "Sending email..." : "Send reset link"}
        </Button>
      </form>
    </div>
  );
};

export default ForgotPassword;
