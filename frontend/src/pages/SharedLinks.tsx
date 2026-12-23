import { useEffect, useState } from "react";
import {
  Ban,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Folder,
  HardDrive,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { Link } from "react-router";
import {
  deleteOwnerShareLink,
  getOwnerShareLinks,
  revokeOwnerShareLink,
  updateOwnerShareLink,
} from "../../services/DriveService";
import { getFileTypeVisual } from "../../services/fileTypeVisual";
import { formatShortDate, getFileSize, mergeUniqueById } from "../../services/fileUtils";
import type {
  OwnerShareLink,
  OwnerShareLinksSummary,
  ShareLinkStatus,
} from "../../types/Drive";
import { ShareSectionTabs } from "../components/drive/ShareSectionTabs";
import { ConfirmDangerModal } from "../components/drive/DriveModals";
import { useToast } from "../contexts/ToastContext";
import { useUploads } from "../contexts/UploadContext";

type StatusFilter = "all" | ShareLinkStatus;

type ConfirmAction =
  | { kind: "revoke"; link: OwnerShareLink }
  | { kind: "delete"; link: OwnerShareLink }
  | null;

function resolveLinkStatus(link: OwnerShareLink): ShareLinkStatus {
  if (link.status) return link.status;
  if (link.revoked_at) return "revoked";
  if (link.item_is_trashed) return "trashed";
  if (link.expires_at && new Date(link.expires_at).getTime() <= Date.now()) {
    return "expired";
  }
  return link.is_active ? "active" : "expired";
}

const STATUS_META: Record<
  ShareLinkStatus,
  { label: string; className: string }
> = {
  active: {
    label: "Active",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  expired: {
    label: "Expired",
    className:
      "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
  revoked: {
    label: "Revoked",
    className:
      "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
  },
  trashed: {
    label: "In Trash",
    className: "border-line bg-surface text-ink-muted",
  },
};

const FILTER_TABS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "expired", label: "Expired" },
  { key: "revoked", label: "Revoked" },
  { key: "trashed", label: "In Trash" },
];

const SharedLinks = () => {
  const { success, error: showError } = useToast();
  const { driveVersion } = useUploads();

  const [refreshTick, setRefreshTick] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [links, setLinks] = useState<OwnerShareLink[]>([]);
  const [summary, setSummary] = useState<OwnerShareLinksSummary | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const requestKey = `${driveVersion}:${refreshTick}:${statusFilter}:${debouncedQuery}`;
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    let cancelled = false;

    getOwnerShareLinks({
      include_inactive: true,
      status: statusFilter,
      q: debouncedQuery || undefined,
      page_size: 20,
    })
      .then((res) => {
        if (cancelled) return;
        setLinks(res.links);
        setNextCursor(res.pagination.next_cursor);
        setHasMore(res.pagination.has_more);
        if (res.summary) setSummary(res.summary);
        setLoadError(null);
        setLoadedKey(requestKey);
      })
      .catch(() => {
        if (cancelled) return;
        setLoadError("Failed to load shared links.");
        setLoadedKey(requestKey);
        showError("Failed to load shared links.");
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey, statusFilter, debouncedQuery, showError]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getOwnerShareLinks({
        include_inactive: true,
        status: statusFilter,
        q: debouncedQuery || undefined,
        cursor: nextCursor,
        page_size: 20,
      });
      setLinks((prev) => mergeUniqueById(prev, res.links));
      setNextCursor(res.pagination.next_cursor);
      setHasMore(res.pagination.has_more);
      if (res.summary) setSummary(res.summary);
    } catch {
      showError("Failed to load more shared links.");
    } finally {
      setLoadingMore(false);
    }
  };

  const counts = summary ?? {
    all: links.length,
    active: links.filter((l) => resolveLinkStatus(l) === "active").length,
    expired: links.filter((l) => resolveLinkStatus(l) === "expired").length,
    revoked: links.filter((l) => resolveLinkStatus(l) === "revoked").length,
    trashed: links.filter((l) => resolveLinkStatus(l) === "trashed").length,
    password_protected: links.filter((l) => l.is_password_protected).length,
  };

  const filteredLinks = links;

  const handleCopy = async (link: OwnerShareLink) => {
    if (!link.token) return;
    const url = `${window.location.origin}/shared/${link.token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(link.id);
      success("Copied share link to clipboard");
      setTimeout(() => {
        setCopiedId((cur) => (cur === link.id ? null : cur));
      }, 2000);
    } catch {
      showError("Could not copy link automatically.");
    }
  };

  const handleToggleDownload = async (link: OwnerShareLink) => {
    const next = !link.allow_download;
    setTogglingId(link.id);
    try {
      const res = await updateOwnerShareLink(link.id, { allow_download: next });
      setLinks((prev) =>
        prev.map((item) => (item.id === link.id ? res.link : item)),
      );
      success(
        next
          ? "Downloads enabled for this link."
          : "Switched link to view-only mode.",
      );
    } catch {
      showError("Could not update download setting.");
    } finally {
      setTogglingId(null);
    }
  };

  const inactiveCount = counts.expired + counts.revoked + counts.trashed;
  const hasActiveFilters =
    statusFilter !== "all" || searchQuery.trim().length > 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
            <Link2 className="size-5 text-accent" />
            Shared links
          </h1>
          <p className="mt-1 text-xs text-ink-muted">
            Track, copy, update permissions, revoke, or delete all public links you have created.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setRefreshTick((n) => n + 1)}
          disabled={loading}
          className="inline-flex items-center gap-2 self-start rounded-xl border border-line bg-raised px-3.5 py-2 text-sm font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
        >
          <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <ShareSectionTabs />

      {/* Summary Stats */}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Total links</p>
          <p className="mt-1 text-2xl font-bold text-ink">{counts.all}</p>
        </div>
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Active</p>
          <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            {counts.active}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Password protected</p>
          <p className="mt-1 text-2xl font-bold text-accent">
            {counts.password_protected}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Inactive</p>
          <p className="mt-1 text-2xl font-bold text-ink-muted">
            {inactiveCount}
          </p>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="tablist"
          aria-label="Filter shared links by status"
          className="flex flex-wrap items-center gap-1.5"
        >
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "border-accent bg-accent text-white shadow-xs"
                    : "border-line bg-raised text-ink-muted hover:bg-surface hover:text-ink"
                }`}
              >
                {tab.label}
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    active
                      ? "bg-white/20 text-white"
                      : "bg-surface text-ink-muted"
                  }`}
                >
                  {counts[tab.key]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by file or folder name"
            className="w-full rounded-xl border border-line bg-raised py-2 pl-9 pr-8 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-muted hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      {loading && links.length === 0 ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-accent" />
        </div>
      ) : loadError && links.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-14 text-center">
          <p className="text-sm font-semibold text-ink">{loadError}</p>
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            className="mt-4 inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white hover:brightness-110"
          >
            <RefreshCw className="size-3.5" />
            Try again
          </button>
        </div>
      ) : counts.all === 0 && !hasActiveFilters ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
          <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
            <Link2 className="size-8" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-ink">
            No shared links yet
          </h2>
          <p className="mt-1 max-w-sm text-sm text-ink-muted">
            Share any file or folder from My Drive to generate a public link and keep track of it here.
          </p>
          <Link
            to="/myfiles"
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-brand-blue/20 transition hover:brightness-110"
          >
            <HardDrive className="size-4" />
            Go to My Drive
          </Link>
        </div>
      ) : filteredLinks.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-14 text-center">
          <h2 className="text-base font-semibold text-ink">
            No matching shared links
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Try changing the status filter or search query.
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter("all");
                setSearchQuery("");
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:bg-surface"
            >
              <X className="size-3.5" />
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <div className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-raised">
          {filteredLinks.map((link) => {
            const st = resolveLinkStatus(link);
            const statusMeta = STATUS_META[st];
            const isFolder =
              link.item_type === "folder" || Boolean(link.shared_folder);
            const itemName =
              link.item_name || (isFolder ? "Shared folder" : "Shared file");
            const fileVisual = !isFolder
              ? getFileTypeVisual(itemName, link.item_mime_type ?? "")
              : null;
            const FileIcon = fileVisual?.Icon;
            const canCopy = st === "active" && Boolean(link.token);
            const canOpen = st === "active" && Boolean(link.token);
            const canEdit = st !== "revoked";
            const busyToggle = togglingId === link.id;

            return (
              <div
                key={link.id}
                className="flex flex-col gap-3 p-4 transition hover:bg-surface/60 lg:flex-row lg:items-center lg:justify-between"
              >
                {/* Item & Metadata */}
                <div className="flex min-w-0 items-start gap-3.5">
                  {isFolder ? (
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                      <Folder className="size-5 fill-accent/20" />
                    </span>
                  ) : FileIcon && fileVisual ? (
                    <span
                      className={`grid size-10 shrink-0 place-items-center rounded-xl ${fileVisual.color}`}
                    >
                      <FileIcon className="size-5" />
                    </span>
                  ) : null}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold text-ink">
                        {itemName}
                      </p>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusMeta.className}`}
                      >
                        {statusMeta.label}
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                      <span>{isFolder ? "Folder" : "File"}</span>
                      {!isFolder && typeof link.item_size === "number" && (
                        <span>• {getFileSize(link.item_size)}</span>
                      )}
                      <span>• Created {formatShortDate(link.created_at)}</span>
                      <span>
                        •{" "}
                        {link.expires_at
                          ? `${st === "expired" ? "Expired" : "Expires"} ${formatShortDate(link.expires_at)}`
                          : "Never expires"}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                          link.allow_download
                            ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            : "border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                        }`}
                      >
                        {link.allow_download ? (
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

                      {link.is_password_protected && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                          <Lock className="size-3" />
                          Password protected
                        </span>
                      )}

                      {link.expires_at && st === "active" && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                          <Clock className="size-3" />
                          Expiring
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Row Actions */}
                <div className="flex flex-wrap items-center gap-1.5 pl-13.5 lg:shrink-0 lg:justify-end lg:pl-0">
                  {canCopy && (
                    <button
                      type="button"
                      onClick={() => void handleCopy(link)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-accent/40 hover:text-accent"
                    >
                      {copiedId === link.id ? (
                        <>
                          <Check className="size-3.5 text-emerald-500" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="size-3.5" />
                          Copy
                        </>
                      )}
                    </button>
                  )}

                  {canOpen && link.token && (
                    <a
                      href={`/shared/${link.token}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open shared page"
                      aria-label={`Open link for ${itemName}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink-muted transition hover:border-accent/40 hover:text-accent"
                    >
                      <ExternalLink className="size-3.5" />
                      <span className="hidden sm:inline">Open</span>
                    </a>
                  )}

                  {st === "active" && (
                    <button
                      type="button"
                      onClick={() => void handleToggleDownload(link)}
                      disabled={busyToggle}
                      title={
                        link.allow_download
                          ? "Switch to view-only"
                          : "Allow downloads"
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink-muted transition hover:border-accent/40 hover:text-accent disabled:opacity-50"
                    >
                      {busyToggle ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : link.allow_download ? (
                        <Eye className="size-3.5" />
                      ) : (
                        <Download className="size-3.5" />
                      )}
                      <span className="hidden xl:inline">
                        {link.allow_download
                          ? "Make view-only"
                          : "Allow download"}
                      </span>
                    </button>
                  )}

                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ kind: "revoke", link })}
                      title="Revoke link"
                      aria-label={`Revoke link for ${itemName}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-600 transition hover:bg-amber-500/20 dark:text-amber-400"
                    >
                      <Ban className="size-3.5" />
                      Revoke
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setConfirmAction({ kind: "delete", link })}
                    title="Delete link record"
                    aria-label={`Delete link for ${itemName}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 p-1.5 text-red-600 transition hover:bg-red-500/20 dark:text-red-400"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasMore && !loading && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={() => void handleLoadMore()}
            disabled={loadingMore}
            className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-5 py-2.5 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
          >
            {loadingMore && <Loader2 className="size-3.5 animate-spin" />}
            Load more links
          </button>
        </div>
      )}

      <ConfirmDangerModal
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === "revoke"
            ? "Revoke share link?"
            : "Delete share link?"
        }
        description={
          confirmAction?.kind === "revoke"
            ? `Anyone using this link for "${confirmAction.link.item_name ?? "this item"}" will immediately lose access. The file or folder itself will not be deleted.`
            : `Remove this link record for "${confirmAction?.link.item_name ?? "this item"}" permanently? The link will stop working and disappear from your list.`
        }
        confirmLabel={
          confirmAction?.kind === "revoke" ? "Revoke link" : "Delete link"
        }
        onClose={() => setConfirmAction(null)}
        onConfirm={async () => {
          if (!confirmAction) return;
          if (confirmAction.kind === "revoke") {
            const res = await revokeOwnerShareLink(confirmAction.link.id);
            setLinks((prev) =>
              prev.map((item) =>
                item.id === confirmAction.link.id ? res.link : item,
              ),
            );
            setRefreshTick((n) => n + 1);
            success("Share link revoked.");
          } else {
            await deleteOwnerShareLink(confirmAction.link.id);
            setLinks((prev) =>
              prev.filter((item) => item.id !== confirmAction.link.id),
            );
            setRefreshTick((n) => n + 1);
            success("Share link deleted.");
          }
        }}
      />
    </div>
  );
};

export default SharedLinks;
