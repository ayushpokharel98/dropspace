import { useForm, useWatch } from "react-hook-form";
import { useNavigate } from "react-router";
import { isAxiosError } from "axios";
import { Mail, User } from "lucide-react";

import { AuthHeader } from "../components/auth/AuthHeader";
import { AuthSwitchLink } from "../components/auth/AuthSwitchLink";
import { Divider } from "../components/auth/Divider";
import { FormError } from "../components/auth/FormError";
import { PasswordStrength } from "../components/auth/PasswordStrength";
import { SocialAuthButtons } from "../components/auth/SocialAuthButtons";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { PasswordField } from "../components/PasswordField";
import { TextField } from "../components/TextField";
import { registerUser } from "../../services/AuthService";

interface SignupFormValues {
  username: string;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  confirmPassword: string;
  acceptTerms: boolean;
}

export const Signup = () => {
  const navigate = useNavigate();
  const {
    register,
    handleSubmit,
    control,
    setError,
    clearErrors,
    formState: { errors, isSubmitting },
  } = useForm<SignupFormValues>({
    defaultValues: {
      username: "",
      firstName: "",
      lastName: "",
      email: "",
      password: "",
      confirmPassword: "",
      acceptTerms: false,
    },
  });

  const password = useWatch({ control, name: "password", defaultValue: "" });

  const onSubmit = async (values: SignupFormValues) => {
    clearErrors();
    try {
      await registerUser({
        username: values.username.trim(),
        first_name: values.firstName.trim(),
        last_name: values.lastName.trim(),
        email: values.email.trim().toLowerCase(),
        password: values.password,
      });
      navigate("/login", {
        replace: true,
        state: {
          success:
            "Account created! Check your email to verify your address, then log in.",
        },
      });
    } catch (err: unknown) {
      if (isAxiosError(err)) {
        const data = err.response?.data as Record<string, unknown> | undefined;
        if (err.response?.status === 429) {
          setError("root", {
            type: "server",
            message:
              (typeof data?.detail === "string" && data.detail) ||
              "Too many signup attempts. Please try again later.",
          });
          return;
        }
        let mapped = false;
        const fieldMap: Array<[string, keyof SignupFormValues]> = [
          ["username", "username"],
          ["email", "email"],
          ["first_name", "firstName"],
          ["last_name", "lastName"],
          ["password", "password"],
        ];
        if (data) {
          for (const [apiField, formField] of fieldMap) {
            const val = data[apiField];
            const msg = Array.isArray(val)
              ? val[0]
              : typeof val === "string"
                ? val
                : null;
            if (typeof msg === "string" && msg.trim()) {
              setError(formField, { type: "server", message: msg });
              mapped = true;
            }
          }
          if (!mapped && typeof data.detail === "string" && data.detail.trim()) {
            setError("root", { type: "server", message: data.detail });
            mapped = true;
          }
        }
        if (mapped) return;
      }
      setError("root", {
        message: "We couldn't create your account. Please try again.",
      });
    }
  };

  return (
    <div className="w-88 max-w-full space-y-6 p-2 sm:w-104 sm:p-4">
      <AuthHeader
        title="Create your account"
        subtitle="Start with 15 GB of free storage."
      />

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <FormError message={errors.root?.message} />

        <TextField
          label="Username"
          autoComplete="username"
          placeholder="ada"
          icon={<User className="size-4" />}
          error={errors.username?.message}
          {...register("username", {
            required: "Enter your username",
            minLength: {
              value: 2,
              message: "Username must be at least 2 characters",
            },
            maxLength: {
              value: 20,
              message: "Username cannot exceed 20 characters",
            },
          })}
        />

        <div className="flex gap-2">
          <TextField
            label="First name"
            autoComplete="given-name"
            placeholder="Ada"
            icon={<User className="size-4" />}
            error={errors.firstName?.message}
            {...register("firstName", {
              required: "Enter your first name",
              minLength: {
                value: 1,
                message: "First name is required",
              },
              maxLength: {
                value: 25,
                message: "First name cannot exceed 25 characters",
              },
            })}
          />

          <TextField
            label="Last name"
            autoComplete="family-name"
            placeholder="Lovelace"
            icon={<User className="size-4" />}
            error={errors.lastName?.message}
            {...register("lastName", {
              required: "Enter your last name",
              minLength: {
                value: 1,
                message: "Last name is required",
              },
              maxLength: {
                value: 25,
                message: "Last name cannot exceed 25 characters",
              },
            })}
          />
        </div>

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

        <div className="space-y-2">
          <PasswordField
            label="Password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            error={errors.password?.message}
            {...register("password", {
              required: "Create a password",
              minLength: {
                value: 8,
                message: "Password must be at least 8 characters",
              },
            })}
          />
          <PasswordStrength password={password} />
        </div>

        <PasswordField
          label="Confirm password"
          autoComplete="new-password"
          placeholder="Re-enter your password"
          error={errors.confirmPassword?.message}
          {...register("confirmPassword", {
            required: "Confirm your password",
            validate: (value) => value === password || "Passwords don't match",
          })}
        />

        <Checkbox
          label="I agree to the DropSpace Terms of Service and Privacy Policy"
          error={errors.acceptTerms?.message}
          {...register("acceptTerms", {
            required: "Accept the terms to create an account",
          })}
        />

        <Button type="submit" loading={isSubmitting}>
          {isSubmitting ? "Creating account" : "Create account"}
        </Button>
      </form>

      <Divider>or sign up with</Divider>
      <SocialAuthButtons />

      <AuthSwitchLink
        prompt="Already have an account?"
        to="/login"
        action="Log in"
      />
    </div>
  );
};
