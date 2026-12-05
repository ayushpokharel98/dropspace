import { useNavigate } from "react-router";
import { AuthHeader } from "../components/auth/AuthHeader";
import { useForm } from "react-hook-form";
import { FormError } from "../components/auth/FormError";
import { Mail } from "lucide-react";
import { TextField } from "../components/TextField";
import { Button } from "../components/Button";
import { requestResetPassword } from "../../services/AuthService";
import type { ForgotPasswordValues } from "../../types/Auth";

const ForgotPassword = () => {
  const navigate = useNavigate();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<ForgotPasswordValues>({ defaultValues: { email: "" } });

  const onSubmit = async(email:ForgotPasswordValues) => {
    try{
        const response = await requestResetPassword(email);
        navigate("/login", { replace: true, state:{"detail":response.detail} });
    }catch{
        setError("root", {"message": "We can't send the verification links right now, please try again later!"})
    }
  };
  return (
    <div className="w-88 max-w-full space-y-6 p-2 sm:w-104 sm:p-4">
      <AuthHeader title="Reset your password" subtitle="" />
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
            {isSubmitting ? "Sending mail..." : "Send mail"}
        </Button>
      </form>
    </div>
  );
};

export default ForgotPassword;
