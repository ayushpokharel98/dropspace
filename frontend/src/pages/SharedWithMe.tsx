import { Users } from "lucide-react";

const SharedWithMe = () => {
  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      <div className="mb-6">
        <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
          <Users className="size-5 text-accent" />
          Shared with me
        </h1>
        <p className="mt-1 text-xs text-ink-muted">
          Files and folders other DropSpace users share with you.
        </p>
      </div>

      <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
        <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
          <Users className="size-8" />
        </span>
        <h2 className="mt-4 text-lg font-semibold text-ink">
          Nothing shared with you yet
        </h2>
        <p className="mt-1 max-w-sm text-sm text-ink-muted">
          When collaborators share folders or files with your account, they will appear here.
        </p>
      </div>
    </div>
  );
};

export default SharedWithMe;
