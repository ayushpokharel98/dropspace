import { useEffect, useRef, useState } from "react";
import {
  BellRing,
  CircleCheck,
  CircleX,
  Info,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";

import type { ToastData, ToastType } from "../../../types/Toast";

const styles: Record<
  ToastType,
  { icon: LucideIcon; text: string; bar: string }
> = {
  success: {
    icon: CircleCheck,
    text: "text-emerald-500",
    bar: "bg-emerald-500",
  },
  error: { icon: CircleX, text: "text-red-500", bar: "bg-red-500" },
  warning: { icon: TriangleAlert, text: "text-amber-500", bar: "bg-amber-500" },
  info: { icon: Info, text: "text-accent", bar: "bg-accent" },
  alert: { icon: BellRing, text: "text-brand-violet", bar: "bg-brand-violet" },
};

const EXIT_MS = 180;

interface ToastItemProps {
  toast: ToastData;
  onDismiss: (id: number) => void;
}

export const ToastItem = ({ toast, onDismiss }: ToastItemProps) => {
  const { id, type, message, duration = 0 } = toast;
  const { icon: Icon, text, bar } = styles[type];
  const [leaving, setLeaving] = useState(false);
  const timeout = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timeout.current), []);

  const close = () => {
    if (leaving) return;
    setLeaving(true);
    timeout.current = setTimeout(() => onDismiss(id), EXIT_MS);
  };

  return (
    <div
      role={type === "error" ? "alert" : "status"}
      className={`group pointer-events-auto relative overflow-hidden rounded-xl border border-line bg-raised shadow-lg shadow-black/10 dark:shadow-black/40
        ${leaving ? "animate-toast-out" : "animate-toast-in motion-reduce:animate-none"}`}
    >
      <div className="flex items-start gap-2.5 py-3 pl-3.5 pr-2.5">
        <Icon className={`mt-px size-4.5 shrink-0 ${text}`} aria-hidden />
        <p className="flex-1 text-[13px] leading-5 text-ink">{message}</p>
        <button
          onClick={close}
          aria-label="Dismiss notification"
          className="rounded-md p-1 text-ink-muted transition hover:bg-surface hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {duration > 0 && (
        <div className="h-0.5 w-full bg-line">
          <div
            onAnimationEnd={close}
            style={{ animationDuration: `${duration}ms` }}
            className={`h-full origin-left animate-toast-progress group-hover:[animation-play-state:paused] ${bar}`}
          />
        </div>
      )}
    </div>
  );
};
