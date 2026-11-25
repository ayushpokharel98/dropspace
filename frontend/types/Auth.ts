export interface TokenResponse{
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
}

export interface LoginFormValues {
  email: string;
  password: string;
  remember: boolean;
}

export interface UserDetail{
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  full_name: string;
  gender: string;
  dob: string;
  last_login: string;
  date_joined: string;
  is_verified: string;
}