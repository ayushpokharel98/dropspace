import { useForm } from "react-hook-form";
import { Link, useNavigate } from "react-router";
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
        watch,
        setError,
        formState: { errors, isSubmitting },
    } = useForm<SignupFormValues>({
        defaultValues: { firstName: "", lastName:"", email: "", password: "", confirmPassword: "", acceptTerms: false },
    });

    const password = watch("password");

    const onSubmit = async ({ confirmPassword : _, ...values }: SignupFormValues) => {
        try {
            // TODO: replace with your API call, e.g. await authApi.signup(values)
            console.log(values);
            navigate("/");
        } catch {
            setError("root", { message: "We couldn't create your account. Try again." });
        }
    };

    return (
        <div className="w-88 max-w-full space-y-6 p-2 sm:w-104 sm:p-4">
            <AuthHeader title="Create your account" subtitle="Start with 15 GB of free storage." />

            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
                <FormError message={errors.root?.message} />

                <TextField
                    label="Username"
                    autoComplete="username"
                    placeholder="@ada"
                    icon={<User className="size-4" />}
                    error={errors.username?.message}
                    {...register("username", {
                        required: "Enter your username",
                        minLength: { value: 2, message: "Username must be at least 2 characters" },
                    })}
                />

                <div className="flex gap-2">

                <TextField
                    label="First name"
                    autoComplete="firstname"
                    placeholder="Ada"
                    icon={<User className="size-4" />}
                    error={errors.firstName?.message}
                    {...register("firstName", {
                        required: "Enter your full name",
                        minLength: { value: 2, message: "Name must be at least 2 characters" },
                    })}
                />

                <TextField
                    label="Last name"
                    autoComplete="lastname"
                    placeholder="Lovelace"
                    icon={<User className="size-4" />}
                    error={errors.lastName?.message}
                    {...register("lastName", {
                        required: "Enter your full name",
                        minLength: { value: 2, message: "Name must be at least 2 characters" },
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
                        pattern: { value: /^\S+@\S+\.\S+$/, message: "Enter a valid email address" },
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
                            minLength: { value: 8, message: "Password must be at least 8 characters" },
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
                    label={
                        <>
                            I agree to the{" "}
                            <Link to="/terms" className="font-medium text-blue-600 hover:underline dark:text-blue-950 dark:underline">
                                Terms
                            </Link>{" "}
                            and{" "}
                            <Link to="/privacy" className="font-medium text-blue-600 hover:underline dark:text-blue-950 dark:underline">
                                Privacy Policy
                            </Link>
                        </>
                    }
                    error={errors.acceptTerms?.message}
                    {...register("acceptTerms", { required: "Accept the terms to create an account" })}
                />

                <Button type="submit" loading={isSubmitting}>
                    {isSubmitting ? "Creating account" : "Create account"}
                </Button>
            </form>

            <Divider>or sign up with</Divider>
            <SocialAuthButtons />

            <AuthSwitchLink prompt="Already have an account?" to="/login" action="Log in" />
        </div>
    );
};