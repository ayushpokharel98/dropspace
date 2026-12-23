/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { isAxiosError } from "axios";
import { getStorageQuota } from "../../services/DriveService";
import {
  cancelUploadSession,
  executeResumableUpload,
} from "../../services/uploadManager";
import type { StorageUsage, UploadTask } from "../../types/Drive";
import { useAuth } from "./AuthContext";
import { useToast } from "./ToastContext";

const MAX_CONCURRENT_FILE_UPLOADS = 3;

interface UploadContextValue {
  tasks: UploadTask[];
  isOnline: boolean;
  storage: StorageUsage | null;
  driveVersion: number;
  bumpDriveVersion: () => void;
  setStorage: (usage: StorageUsage) => void;
  refreshStorage: () => Promise<void>;
  enqueueUploads: (
    files: File[],
    folderId?: string,
    folderName?: string,
  ) => string[];
  cancelUpload: (taskId: string) => Promise<void>;
  retryUpload: (taskId: string) => void;
  dismissTask: (taskId: string) => void;
  clearCompletedTasks: () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

function extractErrorMessage(err: unknown): string {
  if (isAxiosError(err)) {
    const data = err.response?.data as
      | { detail?: string; filename?: string[]; size?: string[] }
      | undefined;
    if (data?.detail) return data.detail;
    if (data?.filename?.[0]) return data.filename[0];
    if (data?.size?.[0]) return data.size[0];
    if (!err.response) return "Network error while uploading to storage.";
  }
  if (err instanceof Error) return err.message;
  return "Upload failed. Please retry.";
}

export const UploadProvider = ({ children }: { children: ReactNode }) => {
  const { user } = useAuth();
  const { success, error: showError } = useToast();
  const [tasks, setTasks] = useState<UploadTask[]>([]);
  const [isOnline, setIsOnline] = useState<boolean>(() => navigator.onLine);
  const [storage, setStorage] = useState<StorageUsage | null>(null);
  const [driveVersion, setDriveVersion] = useState(0);

  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const tasksRef = useRef<UploadTask[]>(tasks);
  const startNextRef = useRef<() => void>(() => {});

  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);

  const bumpDriveVersion = useCallback(() => {
    setDriveVersion((v) => v + 1);
  }, []);

  const refreshStorage = useCallback(async () => {
    if (!user?.is_verified) return;
    try {
      const quota = await getStorageQuota();
      setStorage(quota);
    } catch {
      // Ignore if unverified or logged out
    }
  }, [user?.is_verified]);

  useEffect(() => {
    if (!user?.is_verified) return;
    let active = true;
    getStorageQuota()
      .then((quota) => {
        if (active) setStorage(quota);
      })
      .catch(() => {
        // Ignore if unverified or logged out
      });
    return () => {
      active = false;
    };
  }, [user?.is_verified]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    const hasActive = tasks.some(
      (t) =>
        t.status === "queued" ||
        t.status === "uploading" ||
        t.status === "offline" ||
        t.status === "completing",
    );
    if (!hasActive) return;

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [tasks]);

  const startSingleTask = useCallback(
    (task: UploadTask) => {
      if (controllersRef.current.has(task.id)) return;
      const controller = new AbortController();
      controllersRef.current.set(task.id, controller);

      setTasks((prev) =>
        prev.map((t) =>
          t.id === task.id
            ? {
                ...t,
                status: navigator.onLine ? "uploading" : "offline",
                error: undefined,
              }
            : t,
        ),
      );

      void (async () => {
        let assignedFileId = task.fileId;
        try {
          const result = await executeResumableUpload({
            file: task.file,
            folderId: task.folderId,
            signal: controller.signal,
            onFileIdAssigned: (fid) => {
              assignedFileId = fid;
              setTasks((prev) =>
                prev.map((t) => (t.id === task.id ? { ...t, fileId: fid } : t)),
              );
            },
            onProgress: (snap) => {
              setTasks((prev) =>
                prev.map((t) =>
                  t.id === task.id
                    ? {
                        ...t,
                        fileId: snap.fileId ?? t.fileId,
                        filename: snap.filename ?? t.filename,
                        mode: snap.mode ?? t.mode,
                        status: snap.status,
                        percent: snap.percent,
                        uploadedBytes: snap.uploadedBytes,
                        totalBytes: snap.totalBytes,
                        speedBps: snap.speedBps,
                        etaSeconds: snap.etaSeconds,
                        resumedFromParts: snap.resumedFromParts,
                        totalParts: snap.totalParts,
                        completedPartsCount: snap.completedPartsCount,
                      }
                    : t,
                ),
              );
            },
          });

          setTasks((prev) =>
            prev.map((t) =>
              t.id === task.id
                ? {
                    ...t,
                    filename: result.file.name,
                    status: "done",
                    percent: 100,
                    uploadedBytes: result.file.size,
                    totalBytes: result.file.size,
                    speedBps: 0,
                    etaSeconds: 0,
                  }
                : t,
            ),
          );
          setStorage(result.storage);
          bumpDriveVersion();
          success(`Uploaded "${result.file.name}"`);
        } catch (err) {
          if (controller.signal.aborted) {
            await cancelUploadSession(assignedFileId, task.file, task.folderId);
            void refreshStorage();
            return;
          }
          const msg = extractErrorMessage(err);
          setTasks((prev) =>
            prev.map((t) =>
              t.id === task.id
                ? {
                    ...t,
                    fileId: assignedFileId,
                    status: "error",
                    speedBps: 0,
                    etaSeconds: null,
                    error: msg,
                  }
                : t,
            ),
          );
          showError(`Failed to upload "${task.filename}": ${msg}`);
        } finally {
          controllersRef.current.delete(task.id);
          startNextRef.current();
        }
      })();
    },
    [bumpDriveVersion, refreshStorage, showError, success],
  );

  const startNextQueued = useCallback(() => {
    const activeCount = controllersRef.current.size;
    if (activeCount >= MAX_CONCURRENT_FILE_UPLOADS) return;

    const slots = MAX_CONCURRENT_FILE_UPLOADS - activeCount;
    const queued = tasksRef.current
      .filter((t) => t.status === "queued" && !controllersRef.current.has(t.id))
      .slice(0, slots);

    for (const nextTask of queued) {
      startSingleTask(nextTask);
    }
  }, [startSingleTask]);

  useEffect(() => {
    startNextRef.current = startNextQueued;
  }, [startNextQueued]);

  const enqueueUploads = useCallback(
    (
      files: File[],
      folderId: string = "root",
      folderName: string = "My Drive",
    ): string[] => {
      if (files.length === 0) return [];

      const created: UploadTask[] = files.map((file) => ({
        id: crypto.randomUUID(),
        file,
        folderId,
        folderName,
        filename: file.name,
        status: "queued",
        percent: 0,
        uploadedBytes: 0,
        totalBytes: file.size,
        speedBps: 0,
        etaSeconds: null,
        resumedFromParts: 0,
        totalParts: 1,
        completedPartsCount: 0,
      }));

      const nextList = [...created, ...tasksRef.current];
      tasksRef.current = nextList;
      setTasks(nextList);
      startNextQueued();
      return created.map((t) => t.id);
    },
    [startNextQueued],
  );

  const cancelUpload = useCallback(
    async (taskId: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      const controller = controllersRef.current.get(taskId);
      setTasks((prev) =>
        prev.map((t) =>
          t.id === taskId
            ? { ...t, status: "canceled", speedBps: 0, etaSeconds: null }
            : t,
        ),
      );
      if (controller) {
        controller.abort();
      } else if (target) {
        await cancelUploadSession(target.fileId, target.file, target.folderId);
        void refreshStorage();
      }
    },
    [refreshStorage],
  );

  const retryUpload = useCallback(
    (taskId: string) => {
      const target = tasksRef.current.find((t) => t.id === taskId);
      if (!target) return;
      if (controllersRef.current.size < MAX_CONCURRENT_FILE_UPLOADS) {
        startSingleTask(target);
      } else {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === taskId ? { ...t, status: "queued", error: undefined } : t,
          ),
        );
      }
    },
    [startSingleTask],
  );

  const dismissTask = useCallback((taskId: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
  }, []);

  const clearCompletedTasks = useCallback(() => {
    setTasks((prev) =>
      prev.filter(
        (t) =>
          t.status !== "done" &&
          t.status !== "canceled" &&
          t.status !== "error",
      ),
    );
  }, []);

  return (
    <UploadContext.Provider
      value={{
        tasks,
        isOnline,
        storage,
        driveVersion,
        bumpDriveVersion,
        setStorage,
        refreshStorage,
        enqueueUploads,
        cancelUpload,
        retryUpload,
        dismissTask,
        clearCompletedTasks,
      }}
    >
      {children}
    </UploadContext.Provider>
  );
};

export function useUploads(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) {
    throw new Error("useUploads must be used within an UploadProvider");
  }
  return ctx;
}
