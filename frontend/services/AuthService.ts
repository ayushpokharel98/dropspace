import { apiFetch, publicApiFetch, setAccessToken } from "../services/api";
import type {
  LoginFormValues,
  TokenResponse,
  UserDetail,
} from "../types/Auth";

export async function loginUser(
  credentials: LoginFormValues,
): Promise<void> {
  const data = await publicApiFetch<TokenResponse>(
    "/auth/login/",
    {
      method: "POST",
      data: credentials,
    },
  );
  setAccessToken(data.access);
}

export async function logoutUser(): Promise<void> {
  try {
    await publicApiFetch<void>("/auth/logout/", {
      method: "POST",
    });
  } finally {
    setAccessToken(null);
  }
}

export async function getCurrentUser(): Promise<UserDetail>{
  return apiFetch<UserDetail>("/auth/me/");
}