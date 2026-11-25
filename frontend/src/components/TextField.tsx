import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  icon?: ReactNode;
  trailing?: ReactNode;
}

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(
  ({ label, error, icon, trailing, className = "", id, ...props }, ref) => {
    const autoId = useId();
    const inputId = id ?? autoId;
    const errorId = `${inputId}-error`;

    return (
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-sm font-medium text-slate-800 dark:text-blue-950">
          {label}
        </label>

        <div className="relative">
          {icon && (
            <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-slate-400">
              {icon}
            </span>
          )}

          <input
            ref={ref}
            id={inputId}
            aria-invalid={!!error}
            aria-describedby={error ? errorId : undefined}
            className={`w-full rounded-xl border bg-white py-2.5 text-sm text-slate-900 placeholder:text-slate-400
              outline-none transition focus:ring-4 ${icon ? "pl-10" : "pl-3.5"} ${trailing ? "pr-11" : "pr-3.5"}
              ${
                error
                  ? "border-red-500 focus:ring-red-500/20"
                  : "border-slate-300 focus:border-blue-600 focus:ring-blue-600/20 dark:border-transparent dark:focus:ring-blue-950/30"
              } ${className}`}
            {...props}
          />

          {trailing && <div className="absolute inset-y-0 right-2 flex items-center">{trailing}</div>}
        </div>

        {error && (
          <p id={errorId} role="alert" className="text-xs font-medium text-red-600 dark:text-red-900">
            {error}
          </p>
        )}
      </div>
    );
  }
);
TextField.displayName = "TextField";