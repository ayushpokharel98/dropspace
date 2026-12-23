export interface TokenResponse {
  access: string;
}
export interface AuthCredentials {
  username: string;
  password: string;
}
export interface AuthContextType {
  user: UserDetail | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (credentials: LoginFormValues) => Promise<void>;
  logout: () => Promise<void>;
  updateUser: (user: UserDetail) => void;
}
export interface LoginFormValues {
  email: string;
  password: string;
  remember: boolean;
}
export interface UserDetail {
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  full_name: string;
  gender: string;
  dob: string | null;
  last_login: string | null;
  date_joined: string;
  is_verified: boolean;
  profile_picture: string | null;
}
export interface RegisterPayload {
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  password: string;
}

export interface ProfileUpdatePayload {
  username: string;
  email?: string;
  first_name: string;
  last_name: string;
  gender: string;
  dob: string | null;
}

export interface EmailValues {
  email: string;
}

export type ForgotPasswordValues = EmailValues;

export interface ResetPasswordValues {
  new_password: string;
}

export interface ConfirmResetPasswordPayload {
  token: string;
  new_password: string;
}
