/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { ToastContainer } from "../components/toast/ToastContainer";
import type {
  ToastApi,
  ToastData,
  ToastOptions,
  ToastType,
} from "../../types/Toast";

const MAX_VISIBLE = 5;
const DEFAULT_DURATION = 4000;

export const ToastContext = createContext<ToastApi | null>(null);

export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [toasts, setToasts] = useState<ToastData[]>([]);
  const nextId = useRef(1);

  const dismiss = (id: number) =>
    setToasts((prev) => prev.filter((t) => t.id !== id));
  const clear = () => setToasts([]);

  const show = (
    type: ToastType,
    message: string,
    options: ToastOptions = {},
  ) => {
    const id = nextId.current++;
    const toast: ToastData = {
      id,
      type,
      message,
      duration: options.duration ?? DEFAULT_DURATION,
    };
    setToasts((prev) => [toast, ...prev].slice(0, MAX_VISIBLE));
    return id;
  };

  const api: ToastApi = {
    show,
    success: (m, o) => show("success", m, o),
    error: (m, o) => show("error", m, o),
    warning: (m, o) => show("warning", m, o),
    info: (m, o) => show("info", m, o),
    alert: (m, o) => show("alert", m, o),
    dismiss,
    clear,
  };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <ToastContainer toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
};

export const useToast = (): ToastApi => {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
};
