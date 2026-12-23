import { apiFetch, publicApiFetch, setAccessToken } from "../services/api";
import type {
  ConfirmResetPasswordPayload,
  EmailValues,
  LoginFormValues,
  ProfileUpdatePayload,
  RegisterPayload,
  TokenResponse,
  UserDetail,
} from "../types/Auth";
import type { EmailVerificationAPI, OnlyDetailAPI } from "../types/Normal";
import { clearAllResumeEntries } from "./uploadManager";

export async function registerUser(payload: RegisterPayload): Promise<UserDetail> {
  return publicApiFetch<UserDetail>("/auth/register/", {
    method: "POST",
    data: payload,
  });
}

export async function loginUser(credentials: LoginFormValues): Promise<void> {
  const data = await publicApiFetch<TokenResponse>("/auth/login/", {
    method: "POST",
    data: credentials,
  });
  setAccessToken(data.access);
}

export async function logoutUser(): Promise<void> {
  try {
    await publicApiFetch<void>("/auth/logout/", { method: "POST" });
  } finally {
    setAccessToken(null);
    clearAllResumeEntries();
  }
}

export async function getCurrentUser(): Promise<UserDetail> {
  return apiFetch<UserDetail>("/auth/me/");
}

export async function updateCurrentUser(
  payload: Omit<ProfileUpdatePayload, "email"> & { email?: string },
): Promise<UserDetail> {
  // Never send email in profile PATCH; email changes go through /auth/email-change/.
  const { email: _ignored, ...safePayload } = payload;
  void _ignored;
  return apiFetch<UserDetail>("/auth/me/", { method: "PATCH", data: safePayload });
}

export async function uploadProfilePicture(file: File): Promise<UserDetail> {
  const formData = new FormData();
  formData.append("profile_picture", file);
  return apiFetch<UserDetail>("/auth/profile-picture/", {
    method: "PATCH",
    data: formData,
    // Let the browser/Axios set Content-Type with the multipart boundary.
    headers: { "Content-Type": undefined },
  });
}

export async function requestResetPassword(values: EmailValues) {
  return publicApiFetch<OnlyDetailAPI>("/auth/password-reset/", {
    method: "POST",
    data: values,
  });
}

export async function confirmResetPassword(values: ConfirmResetPasswordPayload) {
  return publicApiFetch<OnlyDetailAPI>("/auth/password-reset/confirm/", {
    method: "POST",
    data: values,
  });
}

export async function sendVerificationMail(values: EmailValues) {
  return publicApiFetch<EmailVerificationAPI>("/auth/resend-verification/", {
    method: "POST",
    data: values,
  });
}

export async function confirmMailVerification(token: string) {
  return publicApiFetch<OnlyDetailAPI>("/auth/verify-email/", {
    method: "POST",
    data: { token },
  });
}

export async function requestEmailChange(email: string) {
  return apiFetch<OnlyDetailAPI>("/auth/email-change/", {
    method: "POST",
    data: { email },
  });
}

export async function confirmEmailChange(token: string) {
  return publicApiFetch<OnlyDetailAPI>("/auth/email-change/confirm/", {
    method: "POST",
    data: { token },
  });
}
