const getScore = (pw: string) =>
  [pw.length >= 8, /[a-z]/.test(pw) && /[A-Z]/.test(pw), /\d/.test(pw), /[^A-Za-z0-9]/.test(pw)].filter(Boolean).length;

const labels = ["Too weak", "Weak", "Fair", "Good", "Strong"];

export const PasswordStrength = ({ password }: { password: string }) => {
  if (!password) return null;
  const score = getScore(password);

  return (
    <div className="space-y-1.5" aria-live="polite">
      <div className="grid grid-cols-4 gap-1.5">
        {[1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className={`h-1.5 rounded-full transition-colors ${
              i <= score ? "bg-blue-600 dark:bg-blue-950" : "bg-slate-200 dark:bg-white/60"
            }`}
          />
        ))}
      </div>
      <p className="text-xs text-slate-500 dark:text-blue-950/80">Password strength: {labels[score]}</p>
    </div>
  );
};