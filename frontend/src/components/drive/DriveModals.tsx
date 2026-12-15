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
  Download,
  Folder,
  FolderOpen,
  Loader2,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import { getFolderTree } from "../../../services/DriveService";
import { getFilePreviewKind } from "../../../services/fileUtils";
import type { DriveFolder } from "../../../types/Drive";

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
  const byParent = new Map<string | null, DriveFolder[]>();
  for (const f of folders) {
    const key = f.is_root ? null : f.parent_id;
    const list = byParent.get(key) ?? [];
    list.push(f);
    byParent.set(key, list);
  }

  const result: TreeNode[] = [];
  const walk = (parentId: string | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    children.sort((a, b) => {
      if (a.is_root !== b.is_root) return a.is_root ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const child of children) {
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
  const [nodes, setNodes] = useState<TreeNode[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError("");
    getFolderTree(itemType === "folder" ? itemId : undefined)
      .then((res) => {
        const flat = buildFlattenedTree(res.folders);
        setNodes(flat);
        setSelectedId(currentParentId || flat[0]?.id || "");
      })
      .catch(() => setError("Failed to load folders."))
      .finally(() => setLoading(false));
  }, [open, itemType, itemId, currentParentId]);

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
  onDownload: () => void;
  onClose: () => void;
}

export const FilePreviewModal = ({
  open,
  filename,
  mimeType,
  previewUrl,
  onDownload,
  onClose,
}: FilePreviewModalProps) => {
  const previewKind = getFilePreviewKind(filename, mimeType);
  const isWidePreview = previewKind === "office" || previewKind === "pdf";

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
              className="max-h-[66vh] w-auto rounded-lg object-contain"
            />
          ) : previewKind === "video" ? (
            <video
              src={previewUrl}
              controls
              className="max-h-[66vh] w-full rounded-lg"
            />
          ) : previewKind === "audio" ? (
            <audio src={previewUrl} controls className="w-full max-w-md" />
          ) : previewKind === "pdf" ? (
            <iframe
              src={previewUrl}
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
                onDownload={onDownload}
              />
            </Suspense>
          ) : (
            <p className="text-sm text-ink-muted">
              Preview is not available for this file type.
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onDownload}
            className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110"
          >
            <Download className="size-4" />
            Download
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
