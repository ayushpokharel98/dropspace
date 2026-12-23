import { useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  Clock,
  Folder,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  Share2,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { Link } from "react-router";
import {
  bulkRevokeUserShares,
  deleteUserShare,
  getSharedByMe,
  revokeUserShare,
  updateUserShare,
} from "../../services/DriveService";
import { getFileTypeVisual } from "../../services/fileTypeVisual";
import {
  formatShortDate,
  getFileSize,
  mergeUniqueById,
} from "../../services/fileUtils";
import type {
  OwnerUserShare,
  OwnerUserSharesSummary,
  UserSharePermission,
  UserShareStatus,
} from "../../types/Drive";
import { ConfirmDangerModal } from "../components/drive/DriveModals";
import { ShareItemModal } from "../components/drive/ShareItemModal";
import { ShareSectionTabs } from "../components/drive/ShareSectionTabs";
import { UserAvatar } from "../components/drive/UserAvatar";
import { useToast } from "../contexts/ToastContext";
import { useUploads } from "../contexts/UploadContext";

type StatusFilter = "all" | UserShareStatus;
type TypeFilter = "all" | "folder" | "file";

type ConfirmAction =
  | { kind: "revoke"; share: OwnerUserShare }
  | { kind: "delete"; share: OwnerUserShare }
  | { kind: "bulk-revoke"; ids: string[] }
  | null;

type ManageTarget = {
  id: string;
  name: string;
  type: "folder" | "file";
} | null;

const STATUS_META: Record<
  UserShareStatus,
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

const SharedByMe = () => {
  const { success, error: showError } = useToast();
  const { driveVersion } = useUploads();

  const [refreshTick, setRefreshTick] = useState(0);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [listState, setListState] = useState<{
    key: string;
    shares: OwnerUserShare[];
    summary: OwnerUserSharesSummary | null;
    nextCursor: string | null;
    hasMore: boolean;
    error: string | null;
  }>({
    key: "",
    shares: [],
    summary: null,
    nextCursor: null,
    hasMore: false,
    error: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [manageTarget, setManageTarget] = useState<ManageTarget>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const requestKey = `${driveVersion}:${refreshTick}:${statusFilter}:${typeFilter}:${debouncedQuery}`;
  const loading = listState.key !== requestKey;
  const shares = loading ? [] : listState.shares;
  const hasMore = !loading && listState.hasMore;
  const nextCursor = loading ? null : listState.nextCursor;
  const loadError = loading ? null : listState.error;

  useEffect(() => {
    let cancelled = false;

    getSharedByMe({
      status: statusFilter,
      item_type: typeFilter === "all" ? undefined : typeFilter,
      q: debouncedQuery || undefined,
      page_size: 20,
    })
      .then((res) => {
        if (cancelled) return;
        setListState({
          key: requestKey,
          shares: res.shares,
          summary: res.summary ?? null,
          nextCursor: res.pagination.next_cursor,
          hasMore: res.pagination.has_more,
          error: null,
        });
        setSelectedIds([]);
      })
      .catch(() => {
        if (cancelled) return;
        setListState((prev) => ({
          key: requestKey,
          shares: [],
          summary: prev.summary,
          nextCursor: null,
          hasMore: false,
          error: "Failed to load shared items.",
        }));
        showError("Failed to load items you have shared.");
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey, statusFilter, typeFilter, debouncedQuery, showError]);

  const handleLoadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getSharedByMe({
        status: statusFilter,
        item_type: typeFilter === "all" ? undefined : typeFilter,
        q: debouncedQuery || undefined,
        cursor: nextCursor,
        page_size: 20,
      });
      setListState((prev) => ({
        ...prev,
        shares: mergeUniqueById(prev.shares, res.shares),
        summary: res.summary ?? prev.summary,
        nextCursor: res.pagination.next_cursor,
        hasMore: res.pagination.has_more,
      }));
    } catch {
      showError("Failed to load more shares.");
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, statusFilter, typeFilter, debouncedQuery, showError]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || loadingMore || loading) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void handleLoadMore();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, loading, handleLoadMore]);

  const handleUpdatePermission = async (
    share: OwnerUserShare,
    nextPerm: UserSharePermission,
  ) => {
    if (share.permission === nextPerm) return;
    setUpdatingId(share.id);
    try {
      const res = await updateUserShare(share.id, { permission: nextPerm });
      setListState((prev) => ({
        ...prev,
        shares: prev.shares.map((item) =>
          item.id === share.id ? res.share : item,
        ),
      }));
      success(
        `Updated @${share.recipient.username}'s permission to ${
          nextPerm === "download" ? "View & download" : "View only"
        }.`,
      );
    } catch {
      showError("Could not update share permission.");
    } finally {
      setUpdatingId(null);
    }
  };

  const counts = listState.summary ?? {
    all: shares.length,
    active: shares.filter((s) => s.status === "active").length,
    expired: shares.filter((s) => s.status === "expired").length,
    revoked: shares.filter((s) => s.status === "revoked").length,
    trashed: shares.filter((s) => s.status === "trashed").length,
  };
  const inactiveCount = counts.expired + counts.revoked + counts.trashed;
  const activeShareIds = shares
    .filter((s) => s.status === "active")
    .map((s) => s.id);
  const allActiveSelected =
    activeShareIds.length > 0 &&
    activeShareIds.every((id) => selectedIds.includes(id));

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleSelectAllActive = () => {
    if (allActiveSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(activeShareIds);
    }
  };

  const hasFilters =
    statusFilter !== "all" ||
    typeFilter !== "all" ||
    searchInput.trim().length > 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
            <Share2 className="size-5 text-accent" />
            Shared by me
          </h1>
          <p className="mt-1 text-xs text-ink-muted">
            Manage permissions, track access, or revoke files and folders you have
            shared directly with other DropSpace users.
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

      {/* Summary stats */}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Total shares</p>
          <p className="mt-1 text-2xl font-bold text-ink">{counts.all}</p>
        </div>
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Active</p>
          <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            {counts.active}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Expired</p>
          <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400">
            {counts.expired}
          </p>
        </div>
        <div className="rounded-2xl border border-line bg-raised p-4">
          <p className="text-xs font-medium text-ink-muted">Revoked / Trash</p>
          <p className="mt-1 text-2xl font-bold text-ink-muted">
            {inactiveCount - counts.expired}
          </p>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Filter shares by status"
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

          <select
            aria-label="Filter by item type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
            className="rounded-xl border border-line bg-raised px-3 py-1.5 text-xs font-semibold text-ink outline-none focus:border-accent"
          >
            <option value="all">All types</option>
            <option value="folder">Folders</option>
            <option value="file">Files</option>
          </select>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Filter by item or recipient"
            className="w-full rounded-xl border border-line bg-raised py-2 pl-9 pr-8 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              aria-label="Clear filter"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-muted hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Bulk action bar */}
      {selectedIds.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-accent/30 bg-accent/10 px-4 py-2.5 text-xs">
          <span className="font-semibold text-ink">
            {selectedIds.length} active{" "}
            {selectedIds.length === 1 ? "share" : "shares"} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="rounded-lg border border-line bg-raised px-2.5 py-1 font-medium text-ink-muted hover:text-ink"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() =>
                setConfirmAction({ kind: "bulk-revoke", ids: selectedIds })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1 font-semibold text-white transition hover:bg-amber-700"
            >
              <Ban className="size-3.5" />
              Revoke selected
            </button>
          </div>
        </div>
      )}

      {/* Content */}
      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-accent" />
        </div>
      ) : loadError ? (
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
      ) : counts.all === 0 && !hasFilters ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
          <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
            <Share2 className="size-8" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-ink">
            You haven&apos;t shared anything yet
          </h2>
          <p className="mt-1 max-w-sm text-sm text-ink-muted">
            Open any file or folder in My Drive and choose &ldquo;Share&rdquo; to
            grant direct access to another DropSpace user.
          </p>
          <Link
            to="/myfiles"
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-2.5 text-sm font-semibold text-white shadow-md hover:brightness-110"
          >
            <HardDrive className="size-4" />
            Go to My Drive
          </Link>
        </div>
      ) : shares.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-14 text-center">
          <h2 className="text-base font-semibold text-ink">No matching shares</h2>
          <p className="mt-1 text-sm text-ink-muted">
            Try changing the status filter or search query.
          </p>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter("all");
                setTypeFilter("all");
                setSearchInput("");
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink hover:bg-surface"
            >
              <X className="size-3.5" />
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-line bg-raised">
          {activeShareIds.length > 0 && (
            <div className="flex items-center gap-2.5 border-b border-line bg-surface/60 px-4 py-2 text-xs text-ink-muted">
              <input
                type="checkbox"
                checked={allActiveSelected}
                onChange={toggleSelectAllActive}
                aria-label="Select all active shares"
                className="size-4 rounded accent-blue-600"
              />
              <span>Select all active on page</span>
            </div>
          )}

          <div className="divide-y divide-line">
            {shares.map((share) => {
              const statusMeta = STATUS_META[share.status];
              const isFolder = share.item_type === "folder";
              const itemName =
                share.item_name || (isFolder ? "Shared folder" : "Shared file");
              const fileVisual = !isFolder
                ? getFileTypeVisual(itemName, share.item_mime_type ?? "")
                : null;
              const FileIcon = fileVisual?.Icon;
              const isActive = share.status === "active";
              const isSelected = selectedIds.includes(share.id);
              const resourceId = isFolder
                ? share.shared_folder
                : share.shared_file;

              return (
                <div
                  key={share.id}
                  className="flex flex-col gap-3 p-4 transition hover:bg-surface/60 lg:flex-row lg:items-center lg:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
                      {isActive ? (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(share.id)}
                          aria-label={`Select share for ${itemName} with ${share.recipient.username}`}
                          className="size-4 rounded accent-blue-600"
                        />
                      ) : (
                        <span className="size-4" />
                      )}
                      {isFolder ? (
                        <span className="grid size-10 place-items-center rounded-xl bg-accent/10 text-accent">
                          <Folder className="size-5 fill-accent/20" />
                        </span>
                      ) : FileIcon && fileVisual ? (
                        <span
                          className={`grid size-10 place-items-center rounded-xl ${fileVisual.color}`}
                        >
                          <FileIcon className="size-5" />
                        </span>
                      ) : null}
                    </div>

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

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                        <span className="inline-flex items-center gap-1.5">
                          <UserAvatar
                            name={share.recipient.full_name}
                            username={share.recipient.username}
                            avatarUrl={share.recipient.profile_picture}
                            sizeClass="size-5"
                            iconSizeClass="size-3"
                          />
                          <span className="font-medium text-ink">
                            {share.recipient.full_name.trim() ||
                              share.recipient.username}
                          </span>
                          <span>@{share.recipient.username}</span>
                        </span>
                        {!isFolder && typeof share.item_size === "number" && (
                          <span>· {getFileSize(share.item_size)}</span>
                        )}
                        <span>· Shared {formatShortDate(share.created_at)}</span>
                        {share.expires_at && (
                          <span className="inline-flex items-center gap-1">
                            · <Clock className="size-3" />{" "}
                            {share.status === "expired" ? "Expired" : "Expires"}{" "}
                            {formatShortDate(share.expires_at)}
                          </span>
                        )}
                        {share.revoked_at && (
                          <span>
                            · Revoked {formatShortDate(share.revoked_at)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex flex-wrap items-center gap-1.5 pl-16 lg:shrink-0 lg:justify-end lg:pl-0">
                    {isActive && (
                      <select
                        aria-label={`Permission for ${share.recipient.username}`}
                        value={share.permission}
                        disabled={updatingId === share.id}
                        onChange={(e) =>
                          void handleUpdatePermission(
                            share,
                            e.target.value as UserSharePermission,
                          )
                        }
                        className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink outline-none focus:border-accent disabled:opacity-60"
                      >
                        <option value="download">View &amp; download</option>
                        <option value="view">View only</option>
                      </select>
                    )}

                    {resourceId && !share.item_is_trashed && (
                      <button
                        type="button"
                        onClick={() =>
                          setManageTarget({
                            id: resourceId,
                            name: itemName,
                            type: share.item_type,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-accent/40 hover:text-accent"
                      >
                        <Users className="size-3.5" />
                        <span className="hidden sm:inline">Access</span>
                      </button>
                    )}

                    {isActive && (
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ kind: "revoke", share })}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-600 transition hover:bg-amber-500/20 dark:text-amber-400"
                      >
                        <Ban className="size-3.5" />
                        Revoke
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setConfirmAction({ kind: "delete", share })}
                      title="Delete share record"
                      aria-label={`Delete share record for ${itemName}`}
                      className="rounded-lg border border-red-500/25 bg-red-500/10 p-1.5 text-red-600 transition hover:bg-red-500/20 dark:text-red-400"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div ref={sentinelRef} className="h-4" />

      {hasMore && !loading && (
        <div className="mt-2 flex justify-center">
          <button
            type="button"
            onClick={() => void handleLoadMore()}
            disabled={loadingMore}
            className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-5 py-2.5 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
          >
            {loadingMore && <Loader2 className="size-3.5 animate-spin" />}
            Load more shares
          </button>
        </div>
      )}

      <ConfirmDangerModal
        open={Boolean(confirmAction)}
        title={
          confirmAction?.kind === "bulk-revoke"
            ? `Revoke ${confirmAction.ids.length} selected shares?`
            : confirmAction?.kind === "revoke"
              ? "Revoke access?"
              : "Delete share record?"
        }
        description={
          confirmAction?.kind === "bulk-revoke"
            ? "Selected recipients will immediately lose access to these shared items. Your original files and folders will remain untouched."
            : confirmAction?.kind === "revoke"
              ? `@${confirmAction.share.recipient.username} will immediately lose access to "${confirmAction.share.item_name ?? "this item"}". Your original resource will remain untouched.`
              : `Remove this share record for "${confirmAction?.share.item_name ?? "this item"}" permanently?`
        }
        confirmLabel={
          confirmAction?.kind === "delete" ? "Delete record" : "Revoke access"
        }
        onClose={() => setConfirmAction(null)}
        onConfirm={async () => {
          if (!confirmAction) return;
          if (confirmAction.kind === "bulk-revoke") {
            const res = await bulkRevokeUserShares({
              share_ids: confirmAction.ids,
            });
            setSelectedIds([]);
            setRefreshTick((n) => n + 1);
            success(res.detail || "Selected shares revoked.");
          } else if (confirmAction.kind === "revoke") {
            await revokeUserShare(confirmAction.share.id);
            setRefreshTick((n) => n + 1);
            success(`Revoked @${confirmAction.share.recipient.username}'s access.`);
          } else {
            await deleteUserShare(confirmAction.share.id);
            setRefreshTick((n) => n + 1);
            success("Share record deleted.");
          }
        }}
      />

      <ShareItemModal
        key={
          manageTarget
            ? `manage-${manageTarget.type}-${manageTarget.id}`
            : "manage-closed"
        }
        open={Boolean(manageTarget)}
        itemName={manageTarget?.name ?? ""}
        itemType={manageTarget?.type ?? "file"}
        itemId={manageTarget?.id ?? ""}
        initialMode="user"
        onClose={() => setManageTarget(null)}
        onCopied={() => success("Copied share link to clipboard")}
        onSharesChanged={() => setRefreshTick((n) => n + 1)}
      />
    </div>
  );
};

export default SharedByMe;
