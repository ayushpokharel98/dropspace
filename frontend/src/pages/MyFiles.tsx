import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import {
  ChevronRight,
  FolderPlus,
  HardDrive,
  LayoutGrid,
  List,
  Loader2,
  Search,
  Share2,
  UploadCloud,
  X,
} from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router";
import {
  createFolder,
  getFolderContents,
  searchDrive,
} from "../../services/DriveService";
import { mergeUniqueById } from "../../services/fileUtils";
import type {
  BreadcrumbItem,
  DriveFile,
  DriveFolder,
} from "../../types/Drive";
import { DriveItemsView } from "../components/drive/DriveItemsView";
import { CreateFolderModal } from "../components/drive/DriveModals";
import { useDriveItemActions } from "../components/drive/useDriveItemActions";
import { useToast } from "../contexts/ToastContext";
import { useUploads } from "../contexts/UploadContext";

const MyFiles = () => {
  const { folderId = "root" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchQuery = (searchParams.get("q") || "").trim();

  const { success, error: showError } = useToast();
  const { enqueueUploads, setStorage, driveVersion } = useUploads();

  const [currentFolder, setCurrentFolder] = useState<DriveFolder | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([]);
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [foldersCursor, setFoldersCursor] = useState<string | null>(null);
  const [foldersHasMore, setFoldersHasMore] = useState(false);
  const [loadingMoreFolders, setLoadingMoreFolders] = useState(false);
  const [filesCursor, setFilesCursor] = useState<string | null>(null);
  const [filesHasMore, setFilesHasMore] = useState(false);
  const [loadingMoreFiles, setLoadingMoreFiles] = useState(false);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const [refreshTick, setRefreshTick] = useState(0);
  const loadData = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const req = searchQuery
      ? searchDrive(searchQuery).then((res) => {
          if (!active) return;
          setFolders(res.folders);
          setFiles(res.files);
          setFoldersCursor(null);
          setFoldersHasMore(false);
          setFilesCursor(null);
          setFilesHasMore(false);
        })
      : getFolderContents(folderId).then((res) => {
          if (!active) return;
          setCurrentFolder(res.folder);
          setBreadcrumbs(res.breadcrumbs);
          setFolders(res.folders);
          setFiles(res.files);
          setFoldersCursor(res.pagination.folders.next_cursor);
          setFoldersHasMore(res.pagination.folders.has_more);
          setFilesCursor(res.pagination.files.next_cursor);
          setFilesHasMore(res.pagination.files.has_more);
          setStorage(res.storage);
        });

    req
      .catch(() => {
        if (active) showError("Failed to load folder contents.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [folderId, searchQuery, setStorage, showError, driveVersion, refreshTick]);

  const handleLoadMoreFolders = useCallback(async () => {
    if (searchQuery || !foldersCursor || loadingMoreFolders) return;
    setLoadingMoreFolders(true);
    try {
      const res = await getFolderContents(folderId, {
        target: "folders",
        folders_cursor: foldersCursor,
      });
      setFolders((prev) => mergeUniqueById(prev, res.folders));
      setFoldersCursor(res.pagination.folders.next_cursor);
      setFoldersHasMore(res.pagination.folders.has_more);
    } catch {
      showError("Failed to load more folders.");
    } finally {
      setLoadingMoreFolders(false);
    }
  }, [folderId, searchQuery, foldersCursor, loadingMoreFolders, showError]);

  const handleLoadMoreFiles = useCallback(async () => {
    if (searchQuery || !filesCursor || loadingMoreFiles) return;
    setLoadingMoreFiles(true);
    try {
      const res = await getFolderContents(folderId, {
        target: "files",
        files_cursor: filesCursor,
      });
      setFiles((prev) => mergeUniqueById(prev, res.files));
      setFilesCursor(res.pagination.files.next_cursor);
      setFilesHasMore(res.pagination.files.has_more);
    } catch {
      showError("Failed to load more files.");
    } finally {
      setLoadingMoreFiles(false);
    }
  }, [folderId, searchQuery, filesCursor, loadingMoreFiles, showError]);

  const actions = useDriveItemActions(() => loadData());

  const activeFolderId = currentFolder?.id || folderId;
  const activeFolderName = currentFolder?.is_root
    ? "My Drive"
    : currentFolder?.name || "My Drive";

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (selected.length > 0) {
      enqueueUploads(selected, activeFolderId, activeFolderName);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (searchQuery) return;
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) {
      enqueueUploads(dropped, activeFolderId, activeFolderName);
    }
  };

  return (
    <div
      className="relative flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10"
      onDragOver={(e) => {
        if (searchQuery) return;
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDragActive(false);
        }
      }}
      onDrop={handleDrop}
    >
      {/* Full-page drag overlay */}
      {dragActive && !searchQuery && (
        <div className="pointer-events-none fixed inset-4 z-40 flex flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-accent bg-accent/10 backdrop-blur-xs">
          <span className="grid size-16 place-items-center rounded-2xl bg-accent text-white shadow-xl">
            <UploadCloud className="size-8" />
          </span>
          <p className="text-lg font-bold text-ink">
            Drop files to upload to "{activeFolderName}"
          </p>
        </div>
      )}

      {/* Top Header & Breadcrumbs */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          {searchQuery ? (
            <div className="flex items-center gap-2">
              <Search className="size-5 text-accent" />
              <h1 className="truncate text-xl font-bold">
                Search results for "{searchQuery}"
              </h1>
              <button
                type="button"
                onClick={() => setSearchParams({})}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink"
              >
                <X className="size-3.5" /> Clear
              </button>
            </div>
          ) : (
            <nav
              aria-label="Breadcrumb"
              className="flex flex-wrap items-center gap-1.5 text-sm"
            >
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1;
                const targetPath = crumb.is_root
                  ? "/myfiles"
                  : `/myfiles/folders/${crumb.id}`;

                return (
                  <span key={crumb.id} className="flex items-center gap-1.5">
                    {idx > 0 && (
                      <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                    )}
                    {isLast ? (
                      <span className="inline-flex items-center gap-2 text-lg font-bold text-ink">
                        {crumb.is_root && (
                          <HardDrive className="size-5 text-accent" />
                        )}
                        {crumb.name}
                      </span>
                    ) : (
                      <Link
                        to={targetPath}
                        className="rounded-lg px-2 py-1 font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
                      >
                        {crumb.name}
                      </Link>
                    )}
                  </span>
                );
              })}
            </nav>
          )}
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center gap-2">
          {!searchQuery && (
            <>
              {currentFolder && !currentFolder.is_root && (
                <button
                  type="button"
                  onClick={() => actions.onShareFolder(currentFolder)}
                  className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-3.5 py-2 text-sm font-semibold text-ink transition hover:border-accent/40 hover:text-accent"
                >
                  <Share2 className="size-4 text-accent" />
                  Share
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowCreateFolder(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-3.5 py-2 text-sm font-semibold text-ink transition hover:border-accent/40 hover:bg-surface"
              >
                <FolderPlus className="size-4 text-accent" />
                New Folder
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md shadow-brand-blue/20 transition hover:brightness-110"
              >
                <UploadCloud className="size-4" />
                Upload Files
              </button>

              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={handleFileInput}
              />
            </>
          )}

          <div className="flex items-center rounded-xl border border-line bg-surface p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              aria-label="Grid view"
              className={`rounded-lg p-1.5 transition ${
                viewMode === "grid"
                  ? "bg-raised text-accent shadow-xs"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              <LayoutGrid className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              aria-label="List view"
              className={`rounded-lg p-1.5 transition ${
                viewMode === "list"
                  ? "bg-raised text-accent shadow-xs"
                  : "text-ink-muted hover:text-ink"
              }`}
            >
              <List className="size-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Content Area */}
      {loading ? (
        <div className="flex h-64 items-center justify-center text-ink-muted">
          <Loader2 className="size-7 animate-spin text-accent" />
        </div>
      ) : folders.length === 0 && files.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
          <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
            <UploadCloud className="size-8" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-ink">
            {searchQuery ? "No matching files or folders" : "This folder is empty"}
          </h2>
          <p className="mt-1 max-w-sm text-sm text-ink-muted">
            {searchQuery
              ? "Try a different keyword or browse your folders."
              : "Drag and drop files anywhere here, upload from your device, or create a subfolder."}
          </p>
          {!searchQuery && (
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => setShowCreateFolder(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2.5 text-sm font-semibold text-ink transition hover:bg-surface"
              >
                <FolderPlus className="size-4 text-accent" />
                New Folder
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2.5 text-sm font-semibold text-white shadow-md hover:brightness-110"
              >
                <UploadCloud className="size-4" />
                Upload Files
              </button>
            </div>
          )}
        </div>
      ) : (
        <DriveItemsView
          folders={folders}
          files={files}
          viewMode={viewMode}
          showLocationBadge={Boolean(searchQuery)}
          foldersHasMore={!searchQuery && foldersHasMore}
          loadingMoreFolders={loadingMoreFolders}
          onLoadMoreFolders={() => void handleLoadMoreFolders()}
          filesHasMore={!searchQuery && filesHasMore}
          loadingMoreFiles={loadingMoreFiles}
          onLoadMoreFiles={() => void handleLoadMoreFiles()}
          {...actions}
        />
      )}

      <CreateFolderModal
        open={showCreateFolder}
        parentName={activeFolderName}
        onClose={() => setShowCreateFolder(false)}
        onSubmit={async (name) => {
          await createFolder({ name, parent_id: activeFolderId });
          success(`Created folder "${name}"`);
          await loadData();
        }}
      />

      {actions.modals}
    </div>
  );
};

export default MyFiles;
