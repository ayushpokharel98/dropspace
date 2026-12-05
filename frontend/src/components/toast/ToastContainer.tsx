import { createPortal } from "react-dom";

import { ToastItem } from "./ToastItem";
import type { ToastData } from "../../../types/Toast";

interface ToastContainerProps {
  toasts: ToastData[];
  onDismiss: (id: number) => void;
}

export const ToastContainer = ({ toasts, onDismiss }: ToastContainerProps) =>
  createPortal(
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-4 top-4 z-100 flex w-[calc(100%-2rem)] flex-col gap-2 sm:w-80"
    >
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>,
    document.body,
  );
