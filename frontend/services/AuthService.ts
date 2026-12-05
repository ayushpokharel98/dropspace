import { AwardIcon } from "lucide-react";
import { apiFetch, publicApiFetch, setAccessToken } from "../services/api";
import type {
    ForgotPasswordValues,
  LoginFormValues,
  ProfileUpdatePayload,
  ResetPasswordValues,
  TokenResponse,
  UserDetail,
} from "../types/Auth";
import type {OnlyDetailAPI} from "../types/Normal"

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
  }
}
export async function getCurrentUser(): Promise<UserDetail> {
  return apiFetch<UserDetail>("/auth/me/");
}
export async function updateCurrentUser(
  payload: ProfileUpdatePayload,
): Promise<UserDetail> {
  return apiFetch<UserDetail>("/auth/me/", { method: "PATCH", data: payload });
}
export async function uploadProfilePicture(file: File): Promise<UserDetail> {
  const formData = new FormData();
  formData.append("profile_picture", file);
  return apiFetch<UserDetail>("/auth/profile-picture/", {
    method: "PATCH",
    data: formData,
    headers: { "Content-Type": "multipart/form-data" },
  });
}

export async function requestResetPassword(values: ForgotPasswordValues) {
  return publicApiFetch<OnlyDetailAPI>("/auth/password-reset/", {
    method: "POST",
    data: values
  });  
}

export async function confirmResetPassword(values: ResetPasswordValues) {
  return publicApiFetch<OnlyDetailAPI>("/auth/password-reset/confirm/", {
    method: "POST",
    data: values
  })
}