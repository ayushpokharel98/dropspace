export interface OnlyDetailAPI {
    detail: string;
}

export interface EmailVerificationAPI{
    detail: string;
    allowed_at?: string;
}

export type LocationStateType = {
  success?: string;
  error?: string;
};