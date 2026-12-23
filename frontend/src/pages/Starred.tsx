import { useCallback, useEffect, useState } from "react";
import { Loader2, Star } from "lucide-react";
import { getStarredItems } from "../../services/DriveService";
import { mergeUniqueById } from "../../services/fileUtils";
import type { DriveFile, DriveFolder } from "../../types/Drive";
import { DriveItemsView } from "../components/drive/DriveItemsView";
import { useDriveItemActions } from "../components/drive/useDriveItemActions";
import { useToast } from "../contexts/ToastContext";
import { useUploads } from "../contexts/UploadContext";

const Starred = () => {
  const { error: showError } = useToast();
  const { driveVersion } = useUploads();
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [foldersCursor, setFoldersCursor] = useState<string | null>(null);
  const [foldersHasMore, setFoldersHasMore] = useState(false);
  const [loadingMoreFolders, setLoadingMoreFolders] = useState(false);
  const [filesCursor, setFilesCursor] = useState<string | null>(null);
  const [filesHasMore, setFilesHasMore] = useState(false);
  const [loadingMoreFiles, setLoadingMoreFiles] = useState(false);
  const [loading, setLoading] = useState(true);

  const [refreshTick, setRefreshTick] = useState(0);
  const loadStarred = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    getStarredItems()
      .then((res) => {
        if (!active) return;
        setFolders(res.folders);
        setFiles(res.files);
        setFoldersCursor(res.pagination.folders.next_cursor);
        setFoldersHasMore(res.pagination.folders.has_more);
        setFilesCursor(res.pagination.files.next_cursor);
        setFilesHasMore(res.pagination.files.has_more);
      })
      .catch(() => {
        if (active) showError("Failed to load Starred items.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [showError, driveVersion, refreshTick]);

  const handleLoadMoreFolders = useCallback(async () => {
    if (!foldersCursor || loadingMoreFolders) return;
    setLoadingMoreFolders(true);
    try {
      const res = await getStarredItems({
        target: "folders",
        folders_cursor: foldersCursor,
      });
      setFolders((prev) => mergeUniqueById(prev, res.folders));
      setFoldersCursor(res.pagination.folders.next_cursor);
      setFoldersHasMore(res.pagination.folders.has_more);
    } catch {
      showError("Failed to load more starred folders.");
    } finally {
      setLoadingMoreFolders(false);
    }
  }, [foldersCursor, loadingMoreFolders, showError]);

  const handleLoadMoreFiles = useCallback(async () => {
    if (!filesCursor || loadingMoreFiles) return;
    setLoadingMoreFiles(true);
    try {
      const res = await getStarredItems({
        target: "files",
        files_cursor: filesCursor,
      });
      setFiles((prev) => mergeUniqueById(prev, res.files));
      setFilesCursor(res.pagination.files.next_cursor);
      setFilesHasMore(res.pagination.files.has_more);
    } catch {
      showError("Failed to load more starred files.");
    } finally {
      setLoadingMoreFiles(false);
    }
  }, [filesCursor, loadingMoreFiles, showError]);

  const actions = useDriveItemActions(() => loadStarred());

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      <div className="mb-6">
        <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
          <Star className="size-5 fill-amber-400 text-amber-400" />
          Starred
        </h1>
        <p className="mt-1 text-xs text-ink-muted">
          Your starred folders and files for quick access.
        </p>
      </div>

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-accent" />
        </div>
      ) : folders.length === 0 && files.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
          <span className="grid size-16 place-items-center rounded-2xl bg-amber-400/10 text-amber-500">
            <Star className="size-8" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-ink">No starred items yet</h2>
          <p className="mt-1 max-w-sm text-sm text-ink-muted">
            Click the star icon on any folder or file in My Drive to pin it here.
          </p>
        </div>
      ) : (
        <DriveItemsView
          folders={folders}
          files={files}
          showLocationBadge
          foldersHasMore={foldersHasMore}
          loadingMoreFolders={loadingMoreFolders}
          onLoadMoreFolders={() => void handleLoadMoreFolders()}
          filesHasMore={filesHasMore}
          loadingMoreFiles={loadingMoreFiles}
          onLoadMoreFiles={() => void handleLoadMoreFiles()}
          {...actions}
        />
      )}

      {actions.modals}
    </div>
  );
};

export default Starred;
