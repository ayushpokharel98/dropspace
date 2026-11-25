import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";

interface CheckboxProps extends InputHTMLAttributes<HTMLInputElement> {
  label: ReactNode;
  error?: string;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(({ label, error, ...props }, ref) => (
  <div className="flex flex-col gap-1">
    <label className="flex cursor-pointer items-start gap-2.5 text-sm text-slate-700 dark:text-blue-950">
      <input
        ref={ref}
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 rounded accent-blue-600 dark:accent-blue-950"
        {...props}
      />
      <span>{label}</span>
    </label>
    {error && (
      <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-900">
        {error}
      </p>
    )}
  </div>
));
Checkbox.displayName = "Checkbox";