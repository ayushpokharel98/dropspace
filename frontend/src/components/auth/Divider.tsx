export const Divider = ({ children }: { children: string }) => (
  <div className="flex items-center gap-3 text-xs text-slate-400 dark:text-blue-950/70" role="separator">
    <span className="h-px flex-1 bg-slate-200 dark:bg-blue-950/20" />
    {children}
    <span className="h-px flex-1 bg-slate-200 dark:bg-blue-950/20" />
  </div>
);