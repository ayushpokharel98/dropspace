import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Globe,
  Link2,
  Loader2,
  Lock,
  UserPlus,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { getFolderTree, getOwnerShareLinks } from "../../../services/DriveService";
import { getFilePreviewKind, mergeUniqueById } from "../../../services/fileUtils";
import type {
  DriveFolder,
  OwnerShareLink,
  ShareItemPayload,
  ShareItemResponse,
  ShareMode,
} from "../../../types/Drive";

const LazyOfficeDocPreview = lazy(() => import("./OfficeDocPreview"));

interface BaseModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  maxWidthClass?: string;
}

const ModalShell = ({
  open,
  title,
  onClose,
  children,
  maxWidthClass = "max-w-md",
}: BaseModalProps) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${maxWidthClass} overflow-hidden rounded-2xl border border-line bg-raised text-ink shadow-2xl`}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-base font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface hover:text-ink"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
};

// ------------------------------------------------------------------
// Create Folder Modal
// ------------------------------------------------------------------

interface CreateFolderModalProps {
  open: boolean;
  parentName: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}

export const CreateFolderModal = ({
  open,
  parentName,
  onClose,
  onSubmit,
}: CreateFolderModalProps) => {
  const [name, setName] = useState("Untitled folder");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName("Untitled folder");
      setError("");
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 20);
    }
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Folder name cannot be empty.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { name?: string | string[]; detail?: string } } })
          ?.response?.data?.name ||
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ||
        "Could not create folder.";
      setError(Array.isArray(msg) ? msg[0] : msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} title="New folder" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <p className="text-xs text-ink-muted">
          Creating inside <span className="font-semibold text-ink">{parentName}</span>
        </p>

        <div>
          <input
            ref={inputRef}
            type="text"
            maxLength={255}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Folder name"
            className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
          />
          {error && <p className="mt-1.5 text-xs text-red-500">{error}</p>}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            Create
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// ------------------------------------------------------------------
// Rename Modal (Folder or File)
// ------------------------------------------------------------------

interface RenameModalProps {
  open: boolean;
  initialName: string;
  itemType: "folder" | "file";
  onClose: () => void;
  onSubmit: (newName: string) => Promise<void>;
}

export const RenameModal = ({
  open,
  initialName,
  itemType,
  onClose,
  onSubmit,
}: RenameModalProps) => {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setName(initialName);
      setError("");
      setTimeout(() => {
        if (!inputRef.current) return;
        inputRef.current.focus();
        const dotIdx =
          itemType === "file" ? initialName.lastIndexOf(".") : -1;
        if (dotIdx > 0) {
          inputRef.current.setSelectionRange(0, dotIdx);
        } else {
          inputRef.current.select();
        }
      }, 20);
    }
  }, [open, initialName, itemType]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Name cannot be empty.");
      return;
    }
    if (trimmed === initialName) {
      onClose();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { name?: string | string[]; detail?: string } } })
          ?.response?.data?.name ||
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ||
        "Could not rename item.";
      setError(Array.isArray(msg) ? msg[0] : msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open={open}
      title={`Rename ${itemType}`}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <input
            ref={inputRef}
            type="text"
            maxLength={255}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
          />
          {error && <p className="mt-1.5 text-xs text-red-500">{error}</p>}
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            Save
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

// ------------------------------------------------------------------
// Move Item Modal (Hierarchical Folder Picker)
// ------------------------------------------------------------------

interface MoveItemModalProps {
  open: boolean;
  itemName: string;
  itemType: "folder" | "file";
  itemId: string;
  currentParentId: string | null;
  onClose: () => void;
  onSubmit: (targetFolderId: string) => Promise<void>;
}

interface TreeNode extends DriveFolder {
  depth: number;
}

function buildFlattenedTree(folders: DriveFolder[]): TreeNode[] {
  const presentIds = new Set(folders.map((f) => f.id));
  const byParent = new Map<string | null, DriveFolder[]>();
  for (const f of folders) {
    // Keep nodes whose parent has not been fetched yet visible at root depth
    const key =
      f.is_root || !f.parent_id || !presentIds.has(f.parent_id)
        ? null
        : f.parent_id;
    const list = byParent.get(key) ?? [];
    list.push(f);
    byParent.set(key, list);
  }

  const result: TreeNode[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    children.sort((a, b) => {
      if (a.is_root !== b.is_root) return a.is_root ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      result.push({ ...child, depth });
      walk(child.id, depth + 1);
    }
  };

  walk(null, 0);
  return result;
}

export const MoveItemModal = ({
  open,
  itemName,
  itemType,
  itemId,
  currentParentId,
  onClose,
  onSubmit,
}: MoveItemModalProps) => {
  const [rawFolders, setRawFolders] = useState<DriveFolder[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const nodes = buildFlattenedTree(rawFolders);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError("");
    setRawFolders([]);
    setNextCursor(null);
    setHasMore(false);
    getFolderTree({
      excludeFolderId: itemType === "folder" ? itemId : undefined,
      pageSize: 50,
    })
      .then((res) => {
        setRawFolders(res.folders);
        setNextCursor(res.pagination.next_cursor);
        setHasMore(res.pagination.has_more);
        const flat = buildFlattenedTree(res.folders);
        setSelectedId(currentParentId || flat[0]?.id || "");
      })
      .catch(() => setError("Failed to load folders."))
      .finally(() => setLoading(false));
  }, [open, itemType, itemId, currentParentId]);

  const handleLoadMoreFolders = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const res = await getFolderTree({
        excludeFolderId: itemType === "folder" ? itemId : undefined,
        cursor: nextCursor,
        pageSize: 50,
      });
      setRawFolders((prev) => mergeUniqueById(prev, res.folders));
      setNextCursor(res.pagination.next_cursor);
      setHasMore(res.pagination.has_more);
    } catch {
      setError("Failed to load more folders.");
    } finally {
      setLoadingMore(false);
    }
  };

  const handleMove = async () => {
    if (!selectedId || selectedId === currentParentId) {
      onClose();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSubmit(selectedId);
      onClose();
    } catch (err: unknown) {
      const data = (
        err as {
          response?: {
            data?: { name?: string | string[]; parent_id?: string | string[]; detail?: string };
          };
        }
      )?.response?.data;
      const msg =
        data?.name || data?.parent_id || data?.detail || "Could not move item.";
      setError(Array.isArray(msg) ? msg[0] : msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      open={open}
      title={`Move "${itemName}"`}
      onClose={onClose}
    >
      <div className="space-y-4">
        <p className="text-xs text-ink-muted">Choose a destination folder:</p>

        <div className="max-h-64 overflow-y-auto rounded-xl border border-line bg-surface p-1.5">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-ink-muted">
              <Loader2 className="size-5 animate-spin" />
            </div>
          ) : nodes.length === 0 ? (
            <p className="py-6 text-center text-xs text-ink-muted">
              No folders available.
            </p>
          ) : (
            nodes.map((node) => {
              const isSelected = selectedId === node.id;
              return (
                <button
                  key={node.id}
                  type="button"
                  onClick={() => setSelectedId(node.id)}
                  style={{ paddingLeft: `${12 + node.depth * 18}px` }}
                  className={`flex w-full items-center gap-2.5 rounded-lg py-2 pr-3 text-left text-sm transition ${
                    isSelected
                      ? "bg-accent text-white font-semibold"
                      : "text-ink hover:bg-canvas"
                  }`}
                >
                  {isSelected ? (
                    <FolderOpen className="size-4 shrink-0" />
                  ) : (
                    <Folder className="size-4 shrink-0 text-accent" />
                  )}
                  <span className="truncate">
                    {node.is_root ? "My Drive" : node.name}
                  </span>
                  {node.id === currentParentId && (
                    <span
                      className={`ml-auto text-[10px] ${
                        isSelected ? "text-white/80" : "text-ink-muted"
                      }`}
                    >
                      Current
                    </span>
                  )}
                </button>
              );
            })
          )}
          {!loading && hasMore && (
            <div className="p-1.5 pt-2">
              <button
                type="button"
                onClick={() => void handleLoadMoreFolders()}
                disabled={loadingMore}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-raised py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:text-accent disabled:opacity-60"
              >
                {loadingMore && <Loader2 className="size-3.5 animate-spin" />}
                Load more folders
              </button>
            </div>
          )}
        </div>

        {error && <p className="text-xs text-red-500">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleMove()}
            disabled={busy || loading || !selectedId}
            className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            Move here
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// ------------------------------------------------------------------
// Confirm Permanent Delete / Empty Trash Modal
// ------------------------------------------------------------------

interface ConfirmDangerModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export const ConfirmDangerModal = ({
  open,
  title,
  description,
  confirmLabel,
  onClose,
  onConfirm,
}: ConfirmDangerModalProps) => {
  const [busy, setBusy] = useState(false);

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} title={title} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-xl border border-red-500/25 bg-red-500/10 p-3.5 text-sm text-red-600 dark:text-red-400">
          <AlertTriangle className="mt-0.5 size-5 shrink-0" />
          <p>{description}</p>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white shadow-md hover:bg-red-700 disabled:opacity-60"
          >
            {busy && <Loader2 className="size-4 animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};

// ------------------------------------------------------------------
// Rich Media, PDF & Office Engine Preview Modal
// ------------------------------------------------------------------

interface FilePreviewModalProps {
  open: boolean;
  filename: string;
  mimeType: string;
  previewUrl: string | null;
  onDownload?: () => void;
  allowDownload?: boolean;
  onClose: () => void;
}

export const FilePreviewModal = ({
  open,
  filename,
  mimeType,
  previewUrl,
  onDownload,
  allowDownload = true,
  onClose,
}: FilePreviewModalProps) => {
  const previewKind = getFilePreviewKind(filename, mimeType);
  const isWidePreview = previewKind === "office" || previewKind === "pdf";
  const resolvedPdfUrl =
    previewUrl && !allowDownload && !previewUrl.includes("#")
      ? `${previewUrl}#toolbar=0&navpanes=0`
      : previewUrl;

  return (
    <ModalShell
      open={open}
      title={filename}
      onClose={onClose}
      maxWidthClass={isWidePreview ? "max-w-5xl" : "max-w-4xl"}
    >
      <div className="space-y-4">
        <div
          className={`flex max-h-[72vh] min-h-56 items-center justify-center overflow-auto rounded-xl border border-line bg-surface ${
            previewKind === "office" ? "p-0" : "p-3"
          }`}
        >
          {!previewUrl ? (
            <Loader2 className="size-6 animate-spin text-accent" />
          ) : previewKind === "image" ? (
            <img
              src={previewUrl}
              alt={filename}
              draggable={allowDownload}
              onContextMenu={!allowDownload ? (e) => e.preventDefault() : undefined}
              className="max-h-[66vh] w-auto rounded-lg object-contain"
            />
          ) : previewKind === "video" ? (
            <video
              src={previewUrl}
              controls
              controlsList={!allowDownload ? "nodownload" : undefined}
              onContextMenu={!allowDownload ? (e) => e.preventDefault() : undefined}
              className="max-h-[66vh] w-full rounded-lg"
            />
          ) : previewKind === "audio" ? (
            <audio
              src={previewUrl}
              controls
              controlsList={!allowDownload ? "nodownload" : undefined}
              onContextMenu={!allowDownload ? (e) => e.preventDefault() : undefined}
              className="w-full max-w-md"
            />
          ) : previewKind === "pdf" ? (
            <iframe
              src={resolvedPdfUrl ?? previewUrl}
              title={filename}
              sandbox="allow-same-origin"
              className="h-[68vh] w-full rounded-lg border-0"
            />
          ) : previewKind === "office" ? (
            <Suspense
              fallback={
                <div className="flex h-[68vh] w-full flex-col items-center justify-center gap-2 text-ink-muted">
                  <Loader2 className="size-6 animate-spin text-accent" />
                  <span className="text-xs">Loading document viewer…</span>
                </div>
              }
            >
              <LazyOfficeDocPreview
                url={previewUrl}
                filename={filename}
                allowDownload={allowDownload}
                onDownload={onDownload}
              />
            </Suspense>
          ) : (
            <p className="text-sm text-ink-muted">
              Preview is not available for this file type.
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2">
          {allowDownload && onDownload ? (
            <button
              type="button"
              onClick={onDownload}
              className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110"
            >
              <Download className="size-4" />
              Download
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted">
              <Eye className="size-3.5" />
              View only — downloads disabled
            </span>
          )}
        </div>
      </div>
    </ModalShell>
  );
};

// ------------------------------------------------------------------
// Share Item Modal (Public Link or Specific User)
// ------------------------------------------------------------------

interface ShareItemModalProps {
  open: boolean;
  itemName: string;
  itemType: "folder" | "file";
  itemId: string;
  onClose: () => void;
  onSubmit: (payload: ShareItemPayload) => Promise<ShareItemResponse>;
  onCopied?: () => void;
}

type ExpiryUnit = "minutes" | "hours" | "days";

const EXPIRY_UNIT_SECONDS: Record<ExpiryUnit, number> = {
  minutes: 60,
  hours: 3600,
  days: 86400,
};

export const ShareItemModal = ({
  open,
  itemName,
  itemType,
  itemId,
  onClose,
  onSubmit,
  onCopied,
}: ShareItemModalProps) => {
  const [mode, setMode] = useState<ShareMode>("public");
  const [recipient, setRecipient] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [expiryPreset, setExpiryPreset] = useState<string>("");
  const [customDuration, setCustomDuration] = useState<string>("1");
  const [customUnit, setCustomUnit] = useState<ExpiryUnit>("days");
  const [allowDownload, setAllowDownload] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [activeLink, setActiveLink] = useState<OwnerShareLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);

  useEffect(() => {
    if (!open || mode !== "public" || !itemId || creatingNew) return;
    let cancelled = false;
    const params =
      itemType === "folder" ? { folder_id: itemId } : { file_id: itemId };

    getOwnerShareLinks(params)
      .then((res) => {
        if (cancelled) return;
        const existing = res.links.find((link) => link.is_active && link.token);
        if (existing?.token) {
          setShareUrl(`${window.location.origin}/shared/${existing.token}`);
          setActiveLink(existing);
          setCopied(false);
        }
      })
      .catch(() => {
        // Leave the create form available if loading existing links fails.
      });

    return () => {
      cancelled = true;
    };
  }, [open, mode, itemType, itemId, creatingNew]);

  const handleModeChange = (nextMode: ShareMode) => {
    setMode(nextMode);
    setError("");
    setShareUrl(null);
    setActiveLink(null);
    setCopied(false);
    setCreatingNew(false);
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onCopied?.();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy link automatically.");
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");

    const trimmedRecipient = recipient.trim();
    if (mode === "user" && !trimmedRecipient) {
      setError("Please enter a username or email to share with.");
      return;
    }

    let resolvedPassword: string | null = null;
    if (password.length > 0) {
      if (!password.trim()) {
        setError("Password cannot consist solely of whitespace.");
        return;
      }
      resolvedPassword = password;
    }

    let expiresIn: number | null = null;
    if (expiryPreset === "custom") {
      const parsed = Number(customDuration);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setError("Expiration duration must be a positive whole number.");
        return;
      }
      expiresIn = parsed * EXPIRY_UNIT_SECONDS[customUnit];
    } else if (expiryPreset !== "") {
      const parsed = Number(expiryPreset);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setError("Invalid expiration duration.");
        return;
      }
      expiresIn = parsed;
    }

    const baseTarget = {
      folder_id: itemType === "folder" ? itemId : null,
      file_id: itemType === "file" ? itemId : null,
      password: resolvedPassword,
      expires_in: expiresIn,
    };

    const payload: ShareItemPayload =
      mode === "public"
        ? { mode: "public", ...baseTarget, allow_download: allowDownload }
        : { mode: "user", recipient: trimmedRecipient, ...baseTarget };

    setBusy(true);
    try {
      const res = await onSubmit(payload);
      if (mode === "user") {
        onClose();
        return;
      }
      if (res.share_url) {
        setCreatingNew(false);
        setShareUrl(res.share_url);
        setActiveLink(res.link ?? null);
        setCopied(false);
      } else {
        onClose();
      }
    } catch (err: unknown) {
      const data = (
        err as { response?: { data?: { detail?: string } } }
      )?.response?.data;
      setError(data?.detail || "Could not share item.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell open={open} title={`Share "${itemName}"`} onClose={onClose}>
      <div className="space-y-4">
        {/* Mode selector */}
        <div
          role="tablist"
          aria-label="Share mode"
          className="grid grid-cols-2 gap-1.5 rounded-xl border border-line bg-surface p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "public"}
            onClick={() => handleModeChange("public")}
            className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${
              mode === "public"
                ? "bg-raised text-accent shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <Globe className="size-3.5 shrink-0" />
            Share publicly
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "user"}
            onClick={() => handleModeChange("user")}
            className={`inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${
              mode === "user"
                ? "bg-raised text-accent shadow-xs"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            <UserPlus className="size-3.5 shrink-0" />
            Share with a user
          </button>
        </div>

        <p className="text-xs text-ink-muted">
          {mode === "public"
            ? `Anyone with the generated link will be able to access this ${itemType}.`
            : `Grant access to this ${itemType} to a specific DropSpace user.`}
        </p>

        {shareUrl && mode === "public" ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-ink">
                Share link ready
              </label>
              <div className="flex items-center gap-2 rounded-xl border border-line bg-surface p-1.5 pl-3">
                <Link2 className="size-4 shrink-0 text-accent" />
                <input
                  type="text"
                  readOnly
                  value={shareUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-110"
                >
                  {copied ? (
                    <>
                      <Check className="size-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>

            {activeLink && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                    activeLink.allow_download
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                  }`}
                >
                  {activeLink.allow_download ? (
                    <>
                      <Download className="size-3" />
                      Downloads allowed
                    </>
                  ) : (
                    <>
                      <Eye className="size-3" />
                      View only
                    </>
                  )}
                </span>
                {activeLink.is_password_protected && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-medium text-ink-muted">
                    <Lock className="size-3" />
                    Password protected
                  </span>
                )}
                {activeLink.expires_at && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-medium text-ink-muted">
                    <Clock className="size-3" />
                    Expires {new Date(activeLink.expires_at).toLocaleDateString()}
                  </span>
                )}
              </div>
            )}

            {error && <p className="text-xs text-red-500">{error}</p>}

            <div className="flex justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setCreatingNew(true);
                  setShareUrl(null);
                  setActiveLink(null);
                  setCopied(false);
                  setError("");
                }}
                className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
              >
                Create another link
              </button>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "user" && (
              <div className="space-y-1.5">
                <label
                  htmlFor="share-recipient"
                  className="text-xs font-semibold text-ink"
                >
                  Username or email
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-ink-muted">
                    <UserPlus className="size-4" />
                  </span>
                  <input
                    id="share-recipient"
                    type="text"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                    placeholder="Enter username or email"
                    autoFocus
                    className="w-full rounded-xl border border-line bg-surface py-2.5 pl-10 pr-3.5 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="share-password"
                className="text-xs font-semibold text-ink"
              >
                Password <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-ink-muted">
                  <Lock className="size-4" />
                </span>
                <input
                  id="share-password"
                  type={showPassword ? "text" : "password"}
                  maxLength={128}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Optional password"
                  className="w-full rounded-xl border border-line bg-surface py-2.5 pl-10 pr-10 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute inset-y-0 right-2 flex items-center rounded-lg px-1.5 text-ink-muted transition hover:text-ink"
                >
                  {showPassword ? (
                    <EyeOff className="size-4" />
                  ) : (
                    <Eye className="size-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="share-expires"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink"
              >
                <Clock className="size-3.5 text-ink-muted" />
                Expires in <span className="font-normal text-ink-muted">(optional)</span>
              </label>
              <select
                id="share-expires"
                value={expiryPreset}
                onChange={(e) => setExpiryPreset(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
              >
                <option value="">Never expires</option>
                <option value="3600">1 hour</option>
                <option value="86400">24 hours</option>
                <option value="604800">7 days</option>
                <option value="2592000">30 days</option>
                <option value="custom">Custom duration…</option>
              </select>

              {expiryPreset === "custom" && (
                <div className="flex gap-2 pt-1">
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={customDuration}
                    onChange={(e) => setCustomDuration(e.target.value)}
                    aria-label="Custom expiration value"
                    className="w-full rounded-xl border border-line bg-surface px-3.5 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  />
                  <select
                    value={customUnit}
                    onChange={(e) => setCustomUnit(e.target.value as ExpiryUnit)}
                    aria-label="Custom expiration unit"
                    className="w-36 shrink-0 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  >
                    <option value="minutes">Minutes</option>
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                  </select>
                </div>
              )}
            </div>

            {mode === "public" && (
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-surface p-3 transition hover:border-accent/40">
                <input
                  type="checkbox"
                  checked={allowDownload}
                  onChange={(e) => setAllowDownload(e.target.checked)}
                  className="mt-0.5 size-4 shrink-0 rounded accent-blue-600"
                />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                    <Download className="size-3.5 text-accent" />
                    Allow downloads
                  </span>
                  <span className="mt-0.5 block text-[11px] text-ink-muted">
                    {allowDownload
                      ? itemType === "folder"
                        ? "Visitors can preview files and download this folder as a .zip archive."
                        : "Visitors can preview and download this file."
                      : "View only — visitors can preview supported files but cannot download."}
                  </span>
                </span>
              </label>
            )}

            {error && <p className="text-xs text-red-500">{error}</p>}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
              >
                {busy && <Loader2 className="size-4 animate-spin" />}
                {mode === "public" ? "Create link" : "Share"}
              </button>
            </div>
          </form>
        )}
      </div>
    </ModalShell>
  );
};
