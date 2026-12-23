import { useCallback, useEffect, useState } from "react";
import {
  Folder,
  Loader2,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  deleteFilePermanently,
  deleteFolderPermanently,
  emptyTrash,
  getTrashItems,
  restoreFile,
  restoreFolder,
} from "../../services/DriveService";
import { formatShortDate, getFileSize, mergeUniqueById } from "../../services/fileUtils";
import type { DriveFile, DriveFolder } from "../../types/Drive";
import { getFileTypeVisual } from "../../services/fileTypeVisual";
import { ConfirmDangerModal } from "../components/drive/DriveModals";
import { useToast } from "../contexts/ToastContext";
import { useUploads } from "../contexts/UploadContext";

type DeleteConfirmTarget =
  | { kind: "empty" }
  | { kind: "folder"; folder: DriveFolder }
  | { kind: "file"; file: DriveFile }
  | null;

const Trash = () => {
  const { success, error: showError } = useToast();
  const { setStorage, bumpDriveVersion, driveVersion } = useUploads();

  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [foldersCursor, setFoldersCursor] = useState<string | null>(null);
  const [foldersHasMore, setFoldersHasMore] = useState(false);
  const [loadingMoreFolders, setLoadingMoreFolders] = useState(false);
  const [filesCursor, setFilesCursor] = useState<string | null>(null);
  const [filesHasMore, setFilesHasMore] = useState(false);
  const [loadingMoreFiles, setLoadingMoreFiles] = useState(false);
  const [retentionDays, setRetentionDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [confirmTarget, setConfirmTarget] = useState<DeleteConfirmTarget>(null);

  const [refreshTick, setRefreshTick] = useState(0);
  const loadTrash = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    getTrashItems()
      .then((res) => {
        if (!active) return;
        setFolders(res.folders);
        setFiles(res.files);
        setFoldersCursor(res.pagination.folders.next_cursor);
        setFoldersHasMore(res.pagination.folders.has_more);
        setFilesCursor(res.pagination.files.next_cursor);
        setFilesHasMore(res.pagination.files.has_more);
        setRetentionDays(res.retention_days);
        setStorage(res.storage);
      })
      .catch(() => {
        if (active) showError("Failed to load Trash.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [setStorage, showError, driveVersion, refreshTick]);

  const handleLoadMoreFolders = useCallback(async () => {
    if (!foldersCursor || loadingMoreFolders) return;
    setLoadingMoreFolders(true);
    try {
      const res = await getTrashItems({
        target: "folders",
        folders_cursor: foldersCursor,
      });
      setFolders((prev) => mergeUniqueById(prev, res.folders));
      setFoldersCursor(res.pagination.folders.next_cursor);
      setFoldersHasMore(res.pagination.folders.has_more);
    } catch {
      showError("Failed to load more trashed folders.");
    } finally {
      setLoadingMoreFolders(false);
    }
  }, [foldersCursor, loadingMoreFolders, showError]);

  const handleLoadMoreFiles = useCallback(async () => {
    if (!filesCursor || loadingMoreFiles) return;
    setLoadingMoreFiles(true);
    try {
      const res = await getTrashItems({
        target: "files",
        files_cursor: filesCursor,
      });
      setFiles((prev) => mergeUniqueById(prev, res.files));
      setFilesCursor(res.pagination.files.next_cursor);
      setFilesHasMore(res.pagination.files.has_more);
    } catch {
      showError("Failed to load more trashed files.");
    } finally {
      setLoadingMoreFiles(false);
    }
  }, [filesCursor, loadingMoreFiles, showError]);

  const handleRestoreFolder = async (folder: DriveFolder) => {
    try {
      await restoreFolder(folder.id);
      success(`Restored "${folder.name}"`);
      bumpDriveVersion();
      await loadTrash();
    } catch {
      showError("Could not restore folder.");
    }
  };

  const handleRestoreFile = async (file: DriveFile) => {
    try {
      await restoreFile(file.id);
      success(`Restored "${file.name}"`);
      bumpDriveVersion();
      await loadTrash();
    } catch {
      showError("Could not restore file.");
    }
  };

  const totalCount = folders.length + files.length;

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
            <Trash2 className="size-5 text-red-500" />
            Trash
          </h1>
          <p className="mt-1 text-xs text-ink-muted">
            Items in Trash are automatically deleted forever after {retentionDays} days.
          </p>
        </div>

        {totalCount > 0 && (
          <button
            type="button"
            onClick={() => setConfirmTarget({ kind: "empty" })}
            className="inline-flex items-center gap-2 self-start rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-600 transition hover:bg-red-500/20 dark:text-red-400"
          >
            <Trash2 className="size-4" />
            Empty Trash
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-accent" />
        </div>
      ) : totalCount === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
          <span className="grid size-16 place-items-center rounded-2xl bg-surface text-ink-muted">
            <Trash2 className="size-8" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-ink">Trash is empty</h2>
          <p className="mt-1 max-w-sm text-sm text-ink-muted">
            Items you move to Trash will appear here so you can restore them if needed.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-line bg-raised">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-muted sm:grid-cols-[minmax(0,1fr)_110px_130px_auto]">
            <span>Item</span>
            <span className="hidden sm:block">Size</span>
            <span className="hidden sm:block">Trashed</span>
            <span className="text-right">Actions</span>
          </div>

          <div className="divide-y divide-line">
            {folders.map((folder) => (
              <div
                key={folder.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_110px_130px_auto]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                    <Folder className="size-4.5" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-ink">
                      {folder.name}
                    </p>
                    <p className="text-[11px] text-ink-muted">Folder</p>
                  </div>
                </div>
                <span className="hidden text-xs text-ink-muted sm:block">—</span>
                <span className="hidden text-xs text-ink-muted sm:block">
                  {formatShortDate(folder.trashed_at)}
                </span>
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleRestoreFolder(folder)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-accent/40 hover:text-accent"
                  >
                    <RotateCcw className="size-3.5" />
                    Restore
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmTarget({ kind: "folder", folder })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-500/20 dark:text-red-400"
                  >
                    <Trash2 className="size-3.5" />
                    Delete forever
                  </button>
                </div>
              </div>
            ))}

            {files.map((file) => {
              const { Icon, color } = getFileTypeVisual(
                file.name,
                file.mime_type,
              );
              return (
                <div
                  key={file.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_110px_130px_auto]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={`grid size-9 shrink-0 place-items-center rounded-xl ${color}`}
                    >
                      <Icon className="size-4.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">
                        {file.name}
                      </p>
                      <p className="text-[11px] text-ink-muted">
                        from {file.folder_name}
                      </p>
                    </div>
                  </div>
                  <span className="hidden text-xs text-ink-muted sm:block">
                    {getFileSize(file.size)}
                  </span>
                  <span className="hidden text-xs text-ink-muted sm:block">
                    {formatShortDate(file.trashed_at)}
                  </span>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleRestoreFile(file)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-accent/40 hover:text-accent"
                    >
                      <RotateCcw className="size-3.5" />
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmTarget({ kind: "file", file })}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-500/20 dark:text-red-400"
                    >
                      <Trash2 className="size-3.5" />
                      Delete forever
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(foldersHasMore || filesHasMore) && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {foldersHasMore && (
            <button
              type="button"
              onClick={() => void handleLoadMoreFolders()}
              disabled={loadingMoreFolders}
              className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
            >
              {loadingMoreFolders && <Loader2 className="size-3.5 animate-spin" />}
              Load more trashed folders
            </button>
          )}
          {filesHasMore && (
            <button
              type="button"
              onClick={() => void handleLoadMoreFiles()}
              disabled={loadingMoreFiles}
              className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
            >
              {loadingMoreFiles && <Loader2 className="size-3.5 animate-spin" />}
              Load more trashed files
            </button>
          )}
        </div>
      )}

      <ConfirmDangerModal
        open={Boolean(confirmTarget)}
        title={
          confirmTarget?.kind === "empty"
            ? "Empty Trash?"
            : "Delete forever?"
        }
        description={
          confirmTarget?.kind === "empty"
            ? "All items in Trash (including all files inside trashed folders) will be permanently removed from DropSpace and RustFS storage. This action cannot be undone."
            : confirmTarget?.kind === "folder"
              ? `Folder "${confirmTarget.folder.name}" and all of its contents will be permanently deleted. This cannot be undone.`
              : confirmTarget?.kind === "file"
                ? `File "${confirmTarget.file.name}" will be permanently deleted from storage. This cannot be undone.`
                : ""
        }
        confirmLabel={
          confirmTarget?.kind === "empty" ? "Empty Trash" : "Delete forever"
        }
        onClose={() => setConfirmTarget(null)}
        onConfirm={async () => {
          if (!confirmTarget) return;
          if (confirmTarget.kind === "empty") {
            const res = await emptyTrash();
            setStorage(res.storage);
            success("Trash emptied.");
          } else if (confirmTarget.kind === "folder") {
            const res = await deleteFolderPermanently(confirmTarget.folder.id);
            setStorage(res.storage);
            success(`Deleted "${confirmTarget.folder.name}" forever.`);
          } else {
            const res = await deleteFilePermanently(confirmTarget.file.id);
            setStorage(res.storage);
            success(`Deleted "${confirmTarget.file.name}" forever.`);
          }
          bumpDriveVersion();
          await loadTrash();
        }}
      />
    </div>
  );
};

export default Trash;
