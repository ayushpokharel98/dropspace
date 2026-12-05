import { useForm } from "react-hook-form";
import { Link, useLocation, useNavigate } from "react-router";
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
import type {LoginFormValues} from "../../types/Auth"
import { useAuth } from "../contexts/AuthContext";
import { useEffect } from "react";
import { useToast } from "../contexts/ToastContext";

export const Login = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {success} = useToast();
  const {login} = useAuth();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({ defaultValues: { email: "", password: "", remember: true } });

  useEffect(()=>{
    if(location.state){
      success(location.state.detail);      
    }
    return ()=> {
      location.state = "";
    }
  }, [location.state])

  const onSubmit = async (values: LoginFormValues) => {
    try {
      await login(values);
      navigate("/");
    } catch(err) {      
      setError("root", { message: "Incorrect email or password. Try again." });
    }
  };

  return (
    <div className="w-88 max-w-full space-y-6 p-2 sm:w-104 sm:p-4">
      <AuthHeader title="Welcome back" subtitle="Log in to access your files." />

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
            pattern: { value: /^\S+@\S+\.\S+$/, message: "Enter a valid email address" },
          })}
        />

        <PasswordField
          label="Password"
          autoComplete="current-password"
          placeholder="Enter your password"
          error={errors.password?.message}
          {...register("password", { required: "Enter your password" })}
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
          {isSubmitting ? "Logging in" : "Log in"}
        </Button>
      </form>

      <Divider>or continue with</Divider>
      <SocialAuthButtons />

      <AuthSwitchLink prompt="New to DropSpace?" to="/signup" action="Create an account" />
    </div>
  );
};