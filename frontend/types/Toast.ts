export type ToastType = "success" | "error" | "warning" | "info" | "alert";

export interface ToastOptions {
  duration?: number;
}

export interface ToastData extends ToastOptions {
  id: number;
  type: ToastType;
  message: string;
}

export interface ToastApi {
  show: (type: ToastType, message: string, options?: ToastOptions) => number;
  success: (message: string, options?: ToastOptions) => number;
  error: (message: string, options?: ToastOptions) => number;
  warning: (message: string, options?: ToastOptions) => number;
  info: (message: string, options?: ToastOptions) => number;
  alert: (message: string, options?: ToastOptions) => number;
  dismiss: (id: number) => void;
  clear: () => void;
}