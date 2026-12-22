import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import {
  Download,
  Eye,
  Folder,
  FolderInput,
  Loader2,
  MoreVertical,
  Pencil,
  Share,
  Star,
  Trash2,
} from "lucide-react";
import { useNavigate } from "react-router";
import {
  canPreviewFile,
  formatShortDate,
  getFileSize,
} from "../../../services/fileUtils";
import type { DriveFile, DriveFolder } from "../../../types/Drive";
import { getFileTypeVisual } from "../../../services/fileTypeVisual";

interface DriveItemsViewProps {
  folders: DriveFolder[];
  files: DriveFile[];
  viewMode?: "grid" | "list";
  showLocationBadge?: boolean;
  onToggleStarFolder: (folder: DriveFolder) => void;
  onRenameFolder: (folder: DriveFolder) => void;
  onMoveFolder: (folder: DriveFolder) => void;
  onShareFolder: (folder: DriveFolder) => void;
  onTrashFolder: (folder: DriveFolder) => void;
  onPreviewOrDownloadFile: (file: DriveFile) => void;
  onDownloadFile: (file: DriveFile) => void;
  onToggleStarFile: (file: DriveFile) => void;
  onRenameFile: (file: DriveFile) => void;
  onMoveFile: (file: DriveFile) => void;
  onShareFile: (file: DriveFile) => void;
  onTrashFile: (file: DriveFile) => void;
  foldersHasMore?: boolean;
  loadingMoreFolders?: boolean;
  onLoadMoreFolders?: () => void;
  filesHasMore?: boolean;
  loadingMoreFiles?: boolean;
  onLoadMoreFiles?: () => void;
}

export const DriveItemsView = ({
  folders,
  files,
  viewMode = "grid",
  showLocationBadge = false,
  onToggleStarFolder,
  onRenameFolder,
  onMoveFolder,
  onShareFolder,
  onTrashFolder,
  onPreviewOrDownloadFile,
  onDownloadFile,
  onToggleStarFile,
  onRenameFile,
  onMoveFile,
  onShareFile,
  onTrashFile,
  foldersHasMore = false,
  loadingMoreFolders = false,
  onLoadMoreFolders,
  filesHasMore = false,
  loadingMoreFiles = false,
  onLoadMoreFiles,
}: DriveItemsViewProps) => {
  const navigate = useNavigate();
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (
        openMenuId &&
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [openMenuId]);

  if (viewMode === "list") {
    return (
      <>
      <div
        ref={containerRef}
        className="overflow-visible rounded-2xl border border-line bg-raised"
      >
        <div className="grid grid-cols-[minmax(0,1fr)_100px_120px_84px] gap-3 border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-muted">
          <span>Name</span>
          <span className="hidden sm:block">Size</span>
          <span className="hidden md:block">Modified</span>
          <span className="text-right">Actions</span>
        </div>

        <div className="divide-y divide-line">
          {folders.map((folder) => (
            <div
              key={folder.id}
              className="grid grid-cols-[minmax(0,1fr)_84px] items-center gap-3 px-4 py-3 text-sm transition hover:bg-surface sm:grid-cols-[minmax(0,1fr)_100px_120px_84px]"
            >
              <button
                type="button"
                onClick={() => navigate(`/myfiles/folders/${folder.id}`)}
                className="flex min-w-0 items-center gap-3 text-left font-medium text-ink"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                  <Folder className="size-4.5 fill-accent/20" />
                </span>
                <span className="truncate">{folder.name}</span>
              </button>
              <span className="hidden text-xs text-ink-muted sm:block">—</span>
              <span className="hidden text-xs text-ink-muted md:block">
                {formatShortDate(folder.updated_at)}
              </span>
              <div className="relative flex items-center justify-end gap-1">
                <button
                  type="button"
                  onClick={() => onToggleStarFolder(folder)}
                  aria-label={folder.is_starred ? "Unstar folder" : "Star folder"}
                  className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-amber-500"
                >
                  <Star
                    className={`size-4 ${
                      folder.is_starred ? "fill-amber-400 text-amber-400" : ""
                    }`}
                  />
                </button>
                <ItemMenuButton
                  isOpen={openMenuId === `folder-${folder.id}`}
                  onToggle={() =>
                    setOpenMenuId((cur) =>
                      cur === `folder-${folder.id}` ? null : `folder-${folder.id}`,
                    )
                  }
                >
                  <MenuAction
                    icon={Pencil}
                    label="Rename"
                    onClick={() => {
                      setOpenMenuId(null);
                      onRenameFolder(folder);
                    }}
                  />
                  <MenuAction
                    icon={FolderInput}
                    label="Move to…"
                    onClick={() => {
                      setOpenMenuId(null);
                      onMoveFolder(folder);
                    }}
                  />
                  <MenuAction
                    icon={Share}
                    label="Share to…"
                    onClick={() => {
                      setOpenMenuId(null);
                      onShareFolder(folder);
                    }}
                  />
                  <MenuAction
                    icon={Trash2}
                    label="Move to Trash"
                    danger
                    onClick={() => {
                      setOpenMenuId(null);
                      onTrashFolder(folder);
                    }}
                  />
                </ItemMenuButton>
              </div>
            </div>
          ))}

          {files.map((file) => {
            const { Icon, color } = getFileTypeVisual(file.name, file.mime_type);
            const canPreview = canPreviewFile(file.name, file.mime_type);
            return (
              <div
                key={file.id}
                className="grid grid-cols-[minmax(0,1fr)_84px] items-center gap-3 px-4 py-3 text-sm transition hover:bg-surface sm:grid-cols-[minmax(0,1fr)_100px_120px_84px]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => onPreviewOrDownloadFile(file)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span
                      className={`grid size-9 shrink-0 place-items-center rounded-xl ${color}`}
                    >
                      <Icon className="size-4.5" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{file.name}</p>
                      {showLocationBadge && (
                        <p className="truncate text-[11px] text-ink-muted">
                          in {file.folder_name}
                        </p>
                      )}
                    </div>
                  </button>
                </div>

                <span className="hidden text-xs text-ink-muted sm:block">
                  {getFileSize(file.size)}
                </span>
                <span className="hidden text-xs text-ink-muted md:block">
                  {formatShortDate(file.updated_at)}
                </span>

                <div className="relative flex items-center justify-end gap-1">
                  <button
                    type="button"
                    onClick={() => onToggleStarFile(file)}
                    aria-label={file.is_starred ? "Unstar file" : "Star file"}
                    className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-amber-500"
                  >
                    <Star
                      className={`size-4 ${
                        file.is_starred ? "fill-amber-400 text-amber-400" : ""
                      }`}
                    />
                  </button>
                  <ItemMenuButton
                    isOpen={openMenuId === `file-${file.id}`}
                    onToggle={() =>
                      setOpenMenuId((cur) =>
                        cur === `file-${file.id}` ? null : `file-${file.id}`,
                      )
                    }
                  >
                    {canPreview && (
                      <MenuAction
                        icon={Eye}
                        label="Preview"
                        onClick={() => {
                          setOpenMenuId(null);
                          onPreviewOrDownloadFile(file);
                        }}
                      />
                    )}
                    <MenuAction
                      icon={Download}
                      label="Download"
                      onClick={() => {
                        setOpenMenuId(null);
                        onDownloadFile(file);
                      }}
                    />
                    <MenuAction
                      icon={Pencil}
                      label="Rename"
                      onClick={() => {
                        setOpenMenuId(null);
                        onRenameFile(file);
                      }}
                    />
                    <MenuAction
                      icon={FolderInput}
                      label="Move to…"
                      onClick={() => {
                        setOpenMenuId(null);
                        onMoveFile(file);
                      }}
                    />
                    <MenuAction
                      icon={Share}
                      label="Share to…"
                      onClick={() => {
                        setOpenMenuId(null);
                        onShareFile(file);
                      }}
                    />
                    <MenuAction
                      icon={Trash2}
                      label="Move to Trash"
                      danger
                      onClick={() => {
                        setOpenMenuId(null);
                        onTrashFile(file);
                      }}
                    />
                  </ItemMenuButton>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {(foldersHasMore && onLoadMoreFolders) ||
      (filesHasMore && onLoadMoreFiles) ? (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {foldersHasMore && onLoadMoreFolders && (
            <button
              type="button"
              onClick={onLoadMoreFolders}
              disabled={loadingMoreFolders}
              className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
            >
              {loadingMoreFolders && <Loader2 className="size-3.5 animate-spin" />}
              Load more folders
            </button>
          )}
          {filesHasMore && onLoadMoreFiles && (
            <button
              type="button"
              onClick={onLoadMoreFiles}
              disabled={loadingMoreFiles}
              className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
            >
              {loadingMoreFiles && <Loader2 className="size-3.5 animate-spin" />}
              Load more files
            </button>
          )}
        </div>
      ) : null}
    </>
    );
  }

  // Grid View
  return (
    <div ref={containerRef} className="space-y-6">
      {folders.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
            Folders ({folders.length}
            {foldersHasMore ? "+" : ""})
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
            {folders.map((folder) => (
              <div
                key={folder.id}
                className="group relative flex items-center justify-between gap-2 rounded-2xl border border-line bg-raised p-3.5 transition hover:border-accent/40 hover:shadow-md"
              >
                <button
                  type="button"
                  onClick={() => navigate(`/myfiles/folders/${folder.id}`)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                    <Folder className="size-5 fill-accent/20" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-ink">
                      {folder.name}
                    </p>
                    <p className="text-[11px] text-ink-muted">
                      {formatShortDate(folder.updated_at)}
                    </p>
                  </div>
                </button>

                <div className="relative flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => onToggleStarFolder(folder)}
                    aria-label={folder.is_starred ? "Unstar folder" : "Star folder"}
                    className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface hover:text-amber-500"
                  >
                    <Star
                      className={`size-4 ${
                        folder.is_starred ? "fill-amber-400 text-amber-400" : ""
                      }`}
                    />
                  </button>
                  <ItemMenuButton
                    isOpen={openMenuId === `folder-${folder.id}`}
                    onToggle={() =>
                      setOpenMenuId((cur) =>
                        cur === `folder-${folder.id}` ? null : `folder-${folder.id}`,
                      )
                    }
                  >
                    <MenuAction
                      icon={Pencil}
                      label="Rename"
                      onClick={() => {
                        setOpenMenuId(null);
                        onRenameFolder(folder);
                      }}
                    />
                    <MenuAction
                      icon={FolderInput}
                      label="Move to…"
                      onClick={() => {
                        setOpenMenuId(null);
                        onMoveFolder(folder);
                      }}
                    />
                    <MenuAction
                      icon={Share}
                      label="Share to…"
                      onClick={() => {
                        setOpenMenuId(null);
                        onShareFolder(folder);
                      }}
                    />
                    <MenuAction
                      icon={Trash2}
                      label="Move to Trash"
                      danger
                      onClick={() => {
                        setOpenMenuId(null);
                        onTrashFolder(folder);
                      }}
                    />
                  </ItemMenuButton>
                </div>
              </div>
            ))}
          </div>
          {foldersHasMore && onLoadMoreFolders && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={onLoadMoreFolders}
                disabled={loadingMoreFolders}
                className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
              >
                {loadingMoreFolders && <Loader2 className="size-3.5 animate-spin" />}
                Load more folders
              </button>
            </div>
          )}
        </section>
      )}

      {files.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
            Files ({files.length}
            {filesHasMore ? "+" : ""})
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
            {files.map((file) => {
              const { Icon, color } = getFileTypeVisual(
                file.name,
                file.mime_type,
              );
              const canPreview = canPreviewFile(file.name, file.mime_type);
              return (
                <div
                  key={file.id}
                  className="group relative flex flex-col justify-between rounded-2xl border border-line bg-raised p-4 transition hover:border-accent/40 hover:shadow-md"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onPreviewOrDownloadFile(file)}
                      className={`grid size-11 place-items-center rounded-xl ${color}`}
                    >
                      <Icon className="size-5" />
                    </button>

                    <div className="relative flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => onToggleStarFile(file)}
                        aria-label={file.is_starred ? "Unstar file" : "Star file"}
                        className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface hover:text-amber-500"
                      >
                        <Star
                          className={`size-4 ${
                            file.is_starred
                              ? "fill-amber-400 text-amber-400"
                              : ""
                          }`}
                        />
                      </button>

                      <ItemMenuButton
                        isOpen={openMenuId === `file-${file.id}`}
                        onToggle={() =>
                          setOpenMenuId((cur) =>
                            cur === `file-${file.id}` ? null : `file-${file.id}`,
                          )
                        }
                      >
                        {canPreview && (
                          <MenuAction
                            icon={Eye}
                            label="Preview"
                            onClick={() => {
                              setOpenMenuId(null);
                              onPreviewOrDownloadFile(file);
                            }}
                          />
                        )}
                        <MenuAction
                          icon={Download}
                          label="Download"
                          onClick={() => {
                            setOpenMenuId(null);
                            onDownloadFile(file);
                          }}
                        />
                        <MenuAction
                          icon={Pencil}
                          label="Rename"
                          onClick={() => {
                            setOpenMenuId(null);
                            onRenameFile(file);
                          }}
                        />
                        <MenuAction
                          icon={FolderInput}
                          label="Move to…"
                          onClick={() => {
                            setOpenMenuId(null);
                            onMoveFile(file);
                          }}
                        />
                        <MenuAction
                          icon={Share}
                          label="Share to…"
                          onClick={() => {
                            setOpenMenuId(null);
                            onShareFile(file);
                          }}
                        />
                        <MenuAction
                          icon={Trash2}
                          label="Move to Trash"
                          danger
                          onClick={() => {
                            setOpenMenuId(null);
                            onTrashFile(file);
                          }}
                        />
                      </ItemMenuButton>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onPreviewOrDownloadFile(file)}
                    className="mt-3 text-left"
                  >
                    <p
                      className="truncate text-sm font-semibold text-ink"
                      title={file.name}
                    >
                      {file.name}
                    </p>
                    <p className="mt-1 text-xs text-ink-muted">
                      {getFileSize(file.size)} · {formatShortDate(file.updated_at)}
                    </p>
                    {showLocationBadge && (
                      <p className="mt-1 truncate text-[11px] text-accent">
                        in {file.folder_name}
                      </p>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
          {filesHasMore && onLoadMoreFiles && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={onLoadMoreFiles}
                disabled={loadingMoreFiles}
                className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
              >
                {loadingMoreFiles && <Loader2 className="size-3.5 animate-spin" />}
                Load more files
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
};

const ItemMenuButton = ({
  isOpen,
  onToggle,
  children,
}: {
  isOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}) => (
  <div className="relative">
    <button
      type="button"
      onClick={onToggle}
      aria-label="Item options"
      className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface hover:text-ink"
    >
      <MoreVertical className="size-4" />
    </button>
    {isOpen && (
      <div
        role="menu"
        className="absolute right-0 top-9 z-30 w-44 overflow-hidden rounded-xl border border-line bg-raised p-1 shadow-xl shadow-black/20"
      >
        {children}
      </div>
    )}
  </div>
);

const MenuAction = ({
  icon: Icon,
  label,
  danger = false,
  onClick,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    role="menuitem"
    onClick={onClick}
    className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
      danger
        ? "text-red-500 hover:bg-red-500/10"
        : "text-ink hover:bg-surface"
    }`}
  >
    <Icon className="size-3.5 shrink-0" />
    <span>{label}</span>
  </button>
);
