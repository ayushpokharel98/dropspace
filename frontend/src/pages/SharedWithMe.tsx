import { useCallback, useEffect, useRef, useState } from "react";
import {
  Clock,
  Download,
  ExternalLink,
  Eye,
  Folder,
  LayoutGrid,
  List,
  Loader2,
  RefreshCw,
  Search,
  Users,
  X,
} from "lucide-react";
import { Link, useNavigate } from "react-router";
import {
  getSharedWithMe,
  getSharedWithMeDownloadUrl,
} from "../../services/DriveService";
import { getFileTypeVisual } from "../../services/fileTypeVisual";
import {
  formatShortDate,
  getFileSize,
  mergeUniqueById,
} from "../../services/fileUtils";
import type {
  RecipientUserShare,
  UserSharePermission,
} from "../../types/Drive";
import { ShareSectionTabs } from "../components/drive/ShareSectionTabs";
import { UserAvatar } from "../components/drive/UserAvatar";
import { useToast } from "../contexts/ToastContext";

type TypeFilter = "all" | "folder" | "file";
type PermFilter = "all" | UserSharePermission;

const SharedWithMe = () => {
  const navigate = useNavigate();
  const { error: showError } = useToast();

  const [refreshTick, setRefreshTick] = useState(0);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [permFilter, setPermFilter] = useState<PermFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("list");

  const [listState, setListState] = useState<{
    key: string;
    shares: RecipientUserShare[];
    nextCursor: string | null;
    hasMore: boolean;
    error: string | null;
  }>({ key: "", shares: [], nextCursor: null, hasMore: false, error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const requestKey = `${refreshTick}:${typeFilter}:${permFilter}:${debouncedQuery}`;
  const loading = listState.key !== requestKey;
  const shares = loading ? [] : listState.shares;
  const hasMore = !loading && listState.hasMore;
  const nextCursor = loading ? null : listState.nextCursor;
  const loadError = loading ? null : listState.error;

  useEffect(() => {
    let cancelled = false;

    getSharedWithMe({
      item_type: typeFilter === "all" ? undefined : typeFilter,
      permission: permFilter === "all" ? undefined : permFilter,
      q: debouncedQuery || undefined,
      page_size: 20,
    })
      .then((res) => {
        if (cancelled) return;
        setListState({
          key: requestKey,
          shares: res.shares,
          nextCursor: res.pagination.next_cursor,
          hasMore: res.pagination.has_more,
          error: null,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setListState({
          key: requestKey,
          shares: [],
          nextCursor: null,
          hasMore: false,
          error: "Failed to load shared items.",
        });
        showError("Failed to load shared items.");
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey, typeFilter, permFilter, debouncedQuery, showError]);

  const handleLoadMore = useCallback(async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await getSharedWithMe({
        item_type: typeFilter === "all" ? undefined : typeFilter,
        permission: permFilter === "all" ? undefined : permFilter,
        q: debouncedQuery || undefined,
        cursor: nextCursor,
        page_size: 20,
      });
      setListState((prev) => ({
        ...prev,
        shares: mergeUniqueById(prev.shares, res.shares),
        nextCursor: res.pagination.next_cursor,
        hasMore: res.pagination.has_more,
      }));
    } catch {
      showError("Failed to load more shared items.");
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, typeFilter, permFilter, debouncedQuery, showError]);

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

  const handleDownloadFile = async (share: RecipientUserShare) => {
    if (!share.allow_download || share.item_type !== "file") return;
    setDownloadingId(share.id);
    try {
      const res = await getSharedWithMeDownloadUrl(share.id);
      const link = document.createElement("a");
      link.href = res.url;
      link.download = res.filename;
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      showError("Could not download this shared file.");
    } finally {
      setDownloadingId(null);
    }
  };

  const hasFilters =
    typeFilter !== "all" ||
    permFilter !== "all" ||
    searchInput.trim().length > 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
            <Users className="size-5 text-accent" />
            Shared with me
          </h1>
          <p className="mt-1 text-xs text-ink-muted">
            Files and folders shared directly with you. Accessing them never uses
            your storage quota.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start">
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-3.5 py-2 text-sm font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
          >
            <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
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

      <ShareSectionTabs />

      {/* Filters */}
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl border border-line bg-surface p-1">
            {(["all", "folder", "file"] as TypeFilter[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold capitalize transition ${
                  typeFilter === t
                    ? "bg-raised text-accent shadow-xs"
                    : "text-ink-muted hover:text-ink"
                }`}
              >
                {t === "all" ? "All items" : `${t}s`}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by permission"
            value={permFilter}
            onChange={(e) => setPermFilter(e.target.value as PermFilter)}
            className="rounded-xl border border-line bg-raised px-3 py-1.5 text-xs font-semibold text-ink outline-none focus:border-accent"
          >
            <option value="all">All permissions</option>
            <option value="download">View &amp; download</option>
            <option value="view">View only</option>
          </select>
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Filter by name or owner"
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
      ) : shares.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
          <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
            <Users className="size-8" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-ink">
            {hasFilters ? "No matching shared items" : "Nothing shared with you yet"}
          </h2>
          <p className="mt-1 max-w-sm text-sm text-ink-muted">
            {hasFilters
              ? "Try changing the filters or search query."
              : "When collaborators share folders or files with your account, they will appear here."}
          </p>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setTypeFilter("all");
                setPermFilter("all");
                setSearchInput("");
              }}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink hover:bg-surface"
            >
              <X className="size-3.5" />
              Clear filters
            </button>
          )}
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {shares.map((share) => {
            const isFolder = share.item_type === "folder";
            const itemName =
              share.item_name || (isFolder ? "Shared folder" : "Shared file");
            const fileVisual = !isFolder
              ? getFileTypeVisual(itemName, share.item_mime_type ?? "")
              : null;
            const FileIcon = fileVisual?.Icon;
            const busyDl = downloadingId === share.id;

            return (
              <div
                key={share.id}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-line bg-raised p-4 transition hover:border-accent/40 hover:shadow-md"
              >
                <Link
                  to={`/sharedwithme/${share.id}`}
                  className="flex flex-col items-start gap-3 text-left"
                >
                  <div className="flex w-full items-start justify-between gap-2">
                    {isFolder ? (
                      <span className="grid size-11 place-items-center rounded-xl bg-accent/10 text-accent">
                        <Folder className="size-5 fill-accent/20" />
                      </span>
                    ) : FileIcon && fileVisual ? (
                      <span
                        className={`grid size-11 place-items-center rounded-xl ${fileVisual.color}`}
                      >
                        <FileIcon className="size-5" />
                      </span>
                    ) : null}

                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        share.allow_download
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {share.allow_download ? (
                        <>
                          <Download className="size-3" />
                          Download
                        </>
                      ) : (
                        <>
                          <Eye className="size-3" />
                          View only
                        </>
                      )}
                    </span>
                  </div>

                  <div className="w-full min-w-0">
                    <p
                      className="truncate text-sm font-semibold text-ink"
                      title={itemName}
                    >
                      {itemName}
                    </p>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      {isFolder
                        ? "Folder"
                        : typeof share.item_size === "number"
                          ? getFileSize(share.item_size)
                          : "File"}
                      {" · "}
                      {formatShortDate(share.created_at)}
                    </p>
                  </div>
                </Link>

                <div className="flex items-center justify-between gap-2 border-t border-line pt-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <UserAvatar
                      name={share.owner.full_name}
                      username={share.owner.username}
                      avatarUrl={share.owner.profile_picture}
                      sizeClass="size-6"
                      iconSizeClass="size-3"
                    />
                    <span className="truncate text-[11px] font-medium text-ink-muted">
                      @{share.owner.username}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {!isFolder && share.allow_download && (
                      <button
                        type="button"
                        onClick={() => void handleDownloadFile(share)}
                        disabled={busyDl}
                        aria-label={`Download ${itemName}`}
                        title="Download"
                        className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface hover:text-accent disabled:opacity-50"
                      >
                        {busyDl ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Download className="size-3.5" />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate(`/sharedwithme/${share.id}`)}
                      aria-label={`Open ${itemName}`}
                      title="Open"
                      className="rounded-lg p-1.5 text-ink-muted transition hover:bg-surface hover:text-accent"
                    >
                      <ExternalLink className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-line bg-raised">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-muted md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_120px_110px_96px]">
            <span>Item</span>
            <span className="hidden md:block">Shared by</span>
            <span className="hidden md:block">Permission</span>
            <span className="hidden md:block">Shared on</span>
            <span className="text-right">Actions</span>
          </div>

          <div className="divide-y divide-line">
            {shares.map((share) => {
              const isFolder = share.item_type === "folder";
              const itemName =
                share.item_name || (isFolder ? "Shared folder" : "Shared file");
              const fileVisual = !isFolder
                ? getFileTypeVisual(itemName, share.item_mime_type ?? "")
                : null;
              const FileIcon = fileVisual?.Icon;
              const busyDl = downloadingId === share.id;

              return (
                <div
                  key={share.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-sm transition hover:bg-surface/60 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_120px_110px_96px]"
                >
                  <Link
                    to={`/sharedwithme/${share.id}`}
                    className="flex min-w-0 items-center gap-3 text-left"
                  >
                    {isFolder ? (
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                        <Folder className="size-4.5 fill-accent/20" />
                      </span>
                    ) : FileIcon && fileVisual ? (
                      <span
                        className={`grid size-9 shrink-0 place-items-center rounded-xl ${fileVisual.color}`}
                      >
                        <FileIcon className="size-4.5" />
                      </span>
                    ) : null}
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">
                        {itemName}
                      </p>
                      <p className="flex flex-wrap items-center gap-x-2 text-[11px] text-ink-muted">
                        <span>
                          {isFolder
                            ? "Folder"
                            : typeof share.item_size === "number"
                              ? getFileSize(share.item_size)
                              : "File"}
                        </span>
                        <span className="md:hidden">
                          · @{share.owner.username}
                        </span>
                        {share.expires_at && (
                          <span className="inline-flex items-center gap-0.5">
                            · <Clock className="size-3" /> Expires{" "}
                            {formatShortDate(share.expires_at)}
                          </span>
                        )}
                      </p>
                    </div>
                  </Link>

                  <div className="hidden min-w-0 items-center gap-2 md:flex">
                    <UserAvatar
                      name={share.owner.full_name}
                      username={share.owner.username}
                      avatarUrl={share.owner.profile_picture}
                      sizeClass="size-7"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-ink">
                        {share.owner.full_name.trim() || share.owner.username}
                      </p>
                      <p className="truncate text-[11px] text-ink-muted">
                        @{share.owner.username}
                      </p>
                    </div>
                  </div>

                  <div className="hidden md:block">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                        share.allow_download
                          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      {share.allow_download ? (
                        <>
                          <Download className="size-3" />
                          Download
                        </>
                      ) : (
                        <>
                          <Eye className="size-3" />
                          View only
                        </>
                      )}
                    </span>
                  </div>

                  <span className="hidden text-xs text-ink-muted md:block">
                    {formatShortDate(share.created_at)}
                  </span>

                  <div className="flex items-center justify-end gap-1">
                    {!isFolder && share.allow_download && (
                      <button
                        type="button"
                        onClick={() => void handleDownloadFile(share)}
                        disabled={busyDl}
                        aria-label={`Download ${itemName}`}
                        title="Download"
                        className="rounded-lg border border-line bg-canvas p-1.5 text-ink-muted transition hover:border-accent/40 hover:text-accent disabled:opacity-50"
                      >
                        {busyDl ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Download className="size-3.5" />
                        )}
                      </button>
                    )}
                    <Link
                      to={`/sharedwithme/${share.id}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink transition hover:border-accent/40 hover:text-accent"
                    >
                      Open
                    </Link>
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
            Load more
          </button>
        </div>
      )}
    </div>
  );
};

export default SharedWithMe;
