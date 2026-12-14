import { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  UploadCloud,
  WifiOff,
  X,
} from "lucide-react";
import { useUploads } from "../../contexts/UploadContext";
import { formatEta, formatSpeed, getFileSize } from "../../../services/fileUtils";
import type { UploadTask } from "../../../types/Drive";

export const UploadProgressTray = () => {
  const {
    tasks,
    isOnline,
    cancelUpload,
    retryUpload,
    dismissTask,
    clearCompletedTasks,
  } = useUploads();
  const [collapsed, setCollapsed] = useState(false);

  if (tasks.length === 0) return null;

  const activeTasks = tasks.filter(
    (t) =>
      t.status === "queued" ||
      t.status === "uploading" ||
      t.status === "offline" ||
      t.status === "completing",
  );
  const doneCount = tasks.filter((t) => t.status === "done").length;
  const errorCount = tasks.filter((t) => t.status === "error").length;

  const totalBytesAll = activeTasks.reduce((sum, t) => sum + t.totalBytes, 0);
  const uploadedBytesAll = activeTasks.reduce((sum, t) => sum + t.uploadedBytes, 0);
  const overallPercent =
    totalBytesAll > 0
      ? Math.min(100, Math.round((uploadedBytesAll / totalBytesAll) * 100))
      : 0;

  let headerText = `${doneCount} upload${doneCount === 1 ? "" : "s"} complete`;
  if (!isOnline && activeTasks.length > 0) {
    headerText = `Offline · Paused (${activeTasks.length})`;
  } else if (activeTasks.length > 0) {
    headerText = `Uploading ${activeTasks.length} file${activeTasks.length === 1 ? "" : "s"} · ${overallPercent}%`;
  } else if (errorCount > 0) {
    headerText = `${errorCount} upload${errorCount === 1 ? "" : "s"} failed`;
  }

  return (
    <aside
      aria-label="File uploads"
      className="fixed bottom-16 right-4 z-50 w-[calc(100%-2rem)] max-w-sm overflow-hidden rounded-2xl border border-line bg-raised shadow-2xl shadow-black/25 sm:bottom-5 sm:right-6"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {!isOnline && activeTasks.length > 0 ? (
            <WifiOff className="size-4 shrink-0 text-amber-500" />
          ) : activeTasks.length > 0 ? (
            <UploadCloud className="size-4 shrink-0 animate-pulse text-accent" />
          ) : errorCount > 0 ? (
            <AlertCircle className="size-4 shrink-0 text-red-500" />
          ) : (
            <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
          )}
          <span className="truncate text-sm font-semibold text-ink">
            {headerText}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand upload tray" : "Collapse upload tray"}
            className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-ink"
          >
            {collapsed ? (
              <ChevronUp className="size-4" />
            ) : (
              <ChevronDown className="size-4" />
            )}
          </button>
          {activeTasks.length === 0 && (
            <button
              type="button"
              onClick={clearCompletedTasks}
              aria-label="Clear finished uploads"
              className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-ink"
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      </div>

      {/* Offline Global Notice */}
      {!collapsed && !isOnline && activeTasks.length > 0 && (
        <div className="flex items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
          <WifiOff className="size-3.5 shrink-0" />
          <span>
            Connection lost. Uploaded chunks are safe — resuming automatically when back online.
          </span>
        </div>
      )}

      {/* Task List */}
      {!collapsed && (
        <div className="max-h-72 divide-y divide-line overflow-y-auto">
          {tasks.map((task) => (
            <UploadTaskRow
              key={task.id}
              task={task}
              onCancel={() => void cancelUpload(task.id)}
              onRetry={() => retryUpload(task.id)}
              onDismiss={() => dismissTask(task.id)}
            />
          ))}
        </div>
      )}
    </aside>
  );
};

interface UploadTaskRowProps {
  task: UploadTask;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
}

const UploadTaskRow = ({
  task,
  onCancel,
  onRetry,
  onDismiss,
}: UploadTaskRowProps) => {
  const isRunning =
    task.status === "queued" ||
    task.status === "uploading" ||
    task.status === "offline" ||
    task.status === "completing";

  const barColor =
    task.status === "error"
      ? "bg-red-500"
      : task.status === "canceled"
        ? "bg-slate-400"
        : task.status === "offline"
          ? "bg-amber-500"
          : task.status === "done"
            ? "bg-emerald-500"
            : "bg-linear-to-r from-brand-cyan via-brand-blue to-brand-violet";

  const etaLabel = formatEta(task.etaSeconds);

  return (
    <div className="space-y-2 px-4 py-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-ink" title={task.filename}>
            {task.filename}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-ink-muted">
            in {task.folderName}
            {task.mode === "multipart" && (
              <>
                {" · "}
                Part {Math.min(task.completedPartsCount + 1, task.totalParts)}/
                {task.totalParts}
              </>
            )}
            {task.resumedFromParts > 0 && (
              <span className="ml-1.5 rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                Resumed ({task.resumedFromParts} parts)
              </span>
            )}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {task.status === "completing" && (
            <Loader2 className="size-4 animate-spin text-accent" />
          )}
          {task.status === "done" && (
            <CheckCircle2 className="size-4 text-emerald-500" />
          )}
          {task.status === "error" && (
            <button
              type="button"
              onClick={onRetry}
              title="Retry upload"
              className="rounded-md p-1 text-accent transition hover:bg-surface"
            >
              <RotateCcw className="size-3.5" />
            </button>
          )}
          {isRunning && task.status !== "completing" ? (
            <button
              type="button"
              onClick={onCancel}
              title="Cancel upload"
              className="rounded-md p-1 text-ink-muted transition hover:bg-red-500/10 hover:text-red-500"
            >
              <X className="size-3.5" />
            </button>
          ) : (
            task.status !== "completing" && (
              <button
                type="button"
                onClick={onDismiss}
                title="Dismiss"
                className="rounded-md p-1 text-ink-muted transition hover:bg-surface hover:text-ink"
              >
                <X className="size-3.5" />
              </button>
            )
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-line">
        <div
          className={`h-full transition-all duration-150 ${barColor}`}
          style={{ width: `${task.percent}%` }}
        />
      </div>

      {/* Status Footer */}
      <div className="flex items-center justify-between gap-2 text-[11px] text-ink-muted">
        <span>
          {getFileSize(task.uploadedBytes)} / {getFileSize(task.totalBytes)} (
          {task.percent}%)
        </span>

        <span className="truncate text-right">
          {task.status === "queued" && "Starting…"}
          {task.status === "uploading" && (
            <>
              {formatSpeed(task.speedBps)}
              {etaLabel ? ` · ${etaLabel}` : ""}
            </>
          )}
          {task.status === "offline" && (
            <span className="font-medium text-amber-500">
              Waiting for internet…
            </span>
          )}
          {task.status === "completing" && "Verifying in storage…"}
          {task.status === "done" && (
            <span className="font-medium text-emerald-500">Completed</span>
          )}
          {task.status === "canceled" && "Canceled"}
          {task.status === "error" && (
            <span className="font-medium text-red-500" title={task.error}>
              {task.error || "Failed"}
            </span>
          )}
        </span>
      </div>
    </div>
  );
};
