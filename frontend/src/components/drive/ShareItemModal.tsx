import { useEffect, useState, type FormEvent } from "react";
import axios from "axios";
import {
  Ban,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  Link2,
  Loader2,
  Lock,
  Search,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import {
  bulkRevokeUserShares,
  createUserShares,
  getOwnerShareLinks,
  getResourceShareAccess,
  revokeUserShare,
  searchUsersForShare,
  shareDriveItem,
  updateUserShare,
} from "../../../services/DriveService";
import { formatShortDate, mergeUniqueById } from "../../../services/fileUtils";
import type {
  OwnerShareLink,
  OwnerUserShare,
  ShareItemResponse,
  ShareMode,
  SharePublicPayload,
  ShareUserSearchResult,
  UserSharePermission,
} from "../../../types/Drive";
import { useToast } from "../../contexts/ToastContext";
import { ModalShell } from "./DriveModals";
import { UserAvatar } from "./UserAvatar";

export interface ShareItemModalProps {
  open: boolean;
  itemName: string;
  itemType: "folder" | "file";
  itemId: string;
  initialMode?: ShareMode;
  onClose: () => void;
  onSubmitPublic?: (payload: SharePublicPayload) => Promise<ShareItemResponse>;
  onCopied?: () => void;
  onSharesChanged?: () => void;
}

type ExpiryUnit = "minutes" | "hours" | "days";

const EXPIRY_UNIT_SECONDS: Record<ExpiryUnit, number> = {
  minutes: 60,
  hours: 3600,
  days: 86400,
};

function parseApiError(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    if (err.response?.status === 429) {
      const detail = (err.response.data as { detail?: string } | undefined)?.detail;
      return detail || "Too many requests. Please wait a moment and try again.";
    }
    const data = err.response?.data as Record<string, unknown> | undefined;
    if (data) {
      for (const key of [
        "recipients",
        "recipient_ids",
        "permission",
        "expires_in",
        "folder_id",
        "file_id",
        "password",
        "detail",
        "non_field_errors",
      ]) {
        const val = data[key];
        if (typeof val === "string" && val.trim()) return val;
        if (Array.isArray(val) && typeof val[0] === "string" && val[0].trim()) {
          return val[0];
        }
      }
    }
  }
  return fallback;
}

function buildExpirySeconds(
  preset: string,
  customDuration: string,
  customUnit: ExpiryUnit,
): { value: number | null; error: string | null } {
  if (preset === "") return { value: null, error: null };
  if (preset === "custom") {
    const parsed = Number(customDuration);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return {
        value: null,
        error: "Expiration duration must be a positive whole number.",
      };
    }
    return { value: parsed * EXPIRY_UNIT_SECONDS[customUnit], error: null };
  }
  const parsed = Number(preset);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return { value: null, error: "Invalid expiration duration." };
  }
  return { value: parsed, error: null };
}

export const ShareItemModal = ({
  open,
  itemName,
  itemType,
  itemId,
  initialMode = "user",
  onClose,
  onSubmitPublic,
  onCopied,
  onSharesChanged,
}: ShareItemModalProps) => {
  const { success, error: showError } = useToast();
  const [mode, setMode] = useState<ShareMode>(initialMode);

  // User-to-user sharing state (never uses password)
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchState, setSearchState] = useState<{
    key: string;
    users: ShareUserSearchResult[];
    nextCursor: string | null;
    hasMore: boolean;
    error: string | null;
  }>({ key: "", users: [], nextCursor: null, hasMore: false, error: null });
  const [loadingMoreUsers, setLoadingMoreUsers] = useState(false);

  const [selectedRecipients, setSelectedRecipients] = useState<
    ShareUserSearchResult[]
  >([]);
  const [permission, setPermission] = useState<UserSharePermission>("download");
  const [userExpiryPreset, setUserExpiryPreset] = useState<string>("");
  const [userCustomDuration, setUserCustomDuration] = useState<string>("7");
  const [userCustomUnit, setUserCustomUnit] = useState<ExpiryUnit>("days");
  const [userBusy, setUserBusy] = useState(false);
  const [userError, setUserError] = useState("");
  const [userSuccess, setUserSuccess] = useState("");

  // Existing resource access list state
  const [accessRefreshTick, setAccessRefreshTick] = useState(0);
  const [accessState, setAccessState] = useState<{
    key: string;
    shares: OwnerUserShare[];
    nextCursor: string | null;
    hasMore: boolean;
    error: string | null;
  }>({ key: "", shares: [], nextCursor: null, hasMore: false, error: null });
  const [loadingMoreAccess, setLoadingMoreAccess] = useState(false);
  const [updatingShareId, setUpdatingShareId] = useState<string | null>(null);
  const [revokingShareId, setRevokingShareId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  // Public link sharing state (preserved independently)
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [publicExpiryPreset, setPublicExpiryPreset] = useState<string>("");
  const [publicCustomDuration, setPublicCustomDuration] = useState<string>("1");
  const [publicCustomUnit, setPublicCustomUnit] = useState<ExpiryUnit>("days");
  const [allowDownload, setAllowDownload] = useState(true);
  const [publicBusy, setPublicBusy] = useState(false);
  const [publicError, setPublicError] = useState("");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [activeLink, setActiveLink] = useState<OwnerShareLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);

  // Debounce user search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Fetch matching users when debounced query >= 2 chars
  const shouldSearchUsers = open && mode === "user" && Boolean(itemId) && debouncedQuery.length >= 2;
  const searchKey = shouldSearchUsers
    ? `${itemType}:${itemId}:${debouncedQuery}:${accessRefreshTick}`
    : "";
  const searchingUsers = shouldSearchUsers && searchState.key !== searchKey;

  useEffect(() => {
    if (!shouldSearchUsers) return;
    let cancelled = false;

    const params =
      itemType === "folder"
        ? { q: debouncedQuery, folder_id: itemId, page_size: 10 }
        : { q: debouncedQuery, file_id: itemId, page_size: 10 };

    searchUsersForShare(params)
      .then((res) => {
        if (cancelled) return;
        setSearchState({
          key: searchKey,
          users: res.users,
          nextCursor: res.pagination.next_cursor,
          hasMore: res.pagination.has_more,
          error: null,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setSearchState({
          key: searchKey,
          users: [],
          nextCursor: null,
          hasMore: false,
          error: parseApiError(err, "Could not search users."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [shouldSearchUsers, searchKey, debouncedQuery, itemType, itemId]);

  // Load existing people with access for this resource
  const shouldLoadAccess = open && mode === "user" && Boolean(itemId);
  const accessKey = shouldLoadAccess
    ? `${itemType}:${itemId}:${accessRefreshTick}`
    : "";
  const loadingAccess = shouldLoadAccess && accessState.key !== accessKey;

  useEffect(() => {
    if (!shouldLoadAccess) return;
    let cancelled = false;

    const params =
      itemType === "folder"
        ? { folder_id: itemId, page_size: 15 }
        : { file_id: itemId, page_size: 15 };

    getResourceShareAccess(params)
      .then((res) => {
        if (cancelled) return;
        setAccessState({
          key: accessKey,
          shares: res.shares,
          nextCursor: res.pagination.next_cursor,
          hasMore: res.pagination.has_more,
          error: null,
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setAccessState({
          key: accessKey,
          shares: [],
          nextCursor: null,
          hasMore: false,
          error: parseApiError(err, "Could not load existing access list."),
        });
      });

    return () => {
      cancelled = true;
    };
  }, [shouldLoadAccess, accessKey, itemType, itemId]);

  // Load existing active public link when on Public tab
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
        // Leave create form available if loading existing links fails.
      });

    return () => {
      cancelled = true;
    };
  }, [open, mode, itemType, itemId, creatingNew]);

  const handleModeChange = (nextMode: ShareMode) => {
    setMode(nextMode);
    setUserError("");
    setUserSuccess("");
    setPublicError("");
    setCopied(false);
    if (nextMode === "public") {
      setCreatingNew(false);
    }
  };

  const activeRecipientIds = new Set(
    accessState.key === accessKey
      ? accessState.shares.map((s) => s.recipient.id)
      : [],
  );
  const selectedIds = new Set(selectedRecipients.map((u) => u.id));

  const handleToggleRecipient = (user: ShareUserSearchResult) => {
    setUserError("");
    setUserSuccess("");
    if (user.has_active_share || activeRecipientIds.has(user.id)) return;
    setSelectedRecipients((prev) =>
      prev.some((u) => u.id === user.id)
        ? prev.filter((u) => u.id !== user.id)
        : [...prev, user],
    );
  };

  const handleLoadMoreUsers = async () => {
    if (!searchState.nextCursor || loadingMoreUsers) return;
    setLoadingMoreUsers(true);
    try {
      const params =
        itemType === "folder"
          ? {
              q: debouncedQuery,
              folder_id: itemId,
              cursor: searchState.nextCursor,
              page_size: 10,
            }
          : {
              q: debouncedQuery,
              file_id: itemId,
              cursor: searchState.nextCursor,
              page_size: 10,
            };
      const res = await searchUsersForShare(params);
      setSearchState((prev) => ({
        ...prev,
        users: mergeUniqueById(prev.users, res.users),
        nextCursor: res.pagination.next_cursor,
        hasMore: res.pagination.has_more,
      }));
    } catch (err) {
      setUserError(parseApiError(err, "Could not load more users."));
    } finally {
      setLoadingMoreUsers(false);
    }
  };

  const handleLoadMoreAccess = async () => {
    if (!accessState.nextCursor || loadingMoreAccess) return;
    setLoadingMoreAccess(true);
    try {
      const params =
        itemType === "folder"
          ? { folder_id: itemId, cursor: accessState.nextCursor, page_size: 15 }
          : { file_id: itemId, cursor: accessState.nextCursor, page_size: 15 };
      const res = await getResourceShareAccess(params);
      setAccessState((prev) => ({
        ...prev,
        shares: mergeUniqueById(prev.shares, res.shares),
        nextCursor: res.pagination.next_cursor,
        hasMore: res.pagination.has_more,
      }));
    } catch (err) {
      showError(parseApiError(err, "Could not load more recipients."));
    } finally {
      setLoadingMoreAccess(false);
    }
  };

  const handleShareWithUsers = async (e: FormEvent) => {
    e.preventDefault();
    setUserError("");
    setUserSuccess("");

    if (selectedRecipients.length === 0) {
      setUserError("Search and select at least one user to share with.");
      return;
    }

    const expiry = buildExpirySeconds(
      userExpiryPreset,
      userCustomDuration,
      userCustomUnit,
    );
    if (expiry.error) {
      setUserError(expiry.error);
      return;
    }

    setUserBusy(true);
    try {
      const res = await createUserShares({
        folder_id: itemType === "folder" ? itemId : null,
        file_id: itemType === "file" ? itemId : null,
        recipient_ids: selectedRecipients.map((u) => u.id),
        permission,
        expires_in: expiry.value,
      });
      const count = res.shares.length;
      const msg = `Shared "${itemName}" with ${count} ${
        count === 1 ? "person" : "people"
      }.`;
      setUserSuccess(msg);
      success(msg);
      setSelectedRecipients([]);
      setSearchInput("");
      setDebouncedQuery("");
      setUserExpiryPreset("");
      setAccessRefreshTick((n) => n + 1);
      onSharesChanged?.();
    } catch (err) {
      setUserError(parseApiError(err, "Could not share this item."));
    } finally {
      setUserBusy(false);
    }
  };

  const handleUpdatePermission = async (
    share: OwnerUserShare,
    nextPerm: UserSharePermission,
  ) => {
    if (share.permission === nextPerm) return;
    setUpdatingShareId(share.id);
    setUserError("");
    try {
      const res = await updateUserShare(share.id, { permission: nextPerm });
      setAccessState((prev) => ({
        ...prev,
        shares: prev.shares.map((item) =>
          item.id === share.id ? res.share : item,
        ),
      }));
      success(
        `Updated @${share.recipient.username}'s access to ${
          nextPerm === "download" ? "View & download" : "View only"
        }.`,
      );
      onSharesChanged?.();
    } catch (err) {
      showError(parseApiError(err, "Could not update permission."));
    } finally {
      setUpdatingShareId(null);
    }
  };

  const handleRevokeOne = async (share: OwnerUserShare) => {
    setRevokingShareId(share.id);
    setUserError("");
    try {
      await revokeUserShare(share.id);
      setAccessState((prev) => ({
        ...prev,
        shares: prev.shares.filter((item) => item.id !== share.id),
      }));
      setAccessRefreshTick((n) => n + 1);
      success(`Revoked @${share.recipient.username}'s access.`);
      onSharesChanged?.();
    } catch (err) {
      showError(parseApiError(err, "Could not revoke access."));
    } finally {
      setRevokingShareId(null);
    }
  };

  const handleRevokeAll = async () => {
    setRevokingAll(true);
    setUserError("");
    try {
      const payload =
        itemType === "folder" ? { folder_id: itemId } : { file_id: itemId };
      const res = await bulkRevokeUserShares(payload);
      setAccessRefreshTick((n) => n + 1);
      success(res.detail || "Revoked all access.");
      onSharesChanged?.();
    } catch (err) {
      showError(parseApiError(err, "Could not revoke all access."));
    } finally {
      setRevokingAll(false);
    }
  };

  const handleCopyPublicLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onCopied?.();
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setPublicError("Could not copy link automatically.");
    }
  };

  const handlePublicSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPublicError("");

    let resolvedPassword: string | null = null;
    if (password.length > 0) {
      if (!password.trim()) {
        setPublicError("Password cannot consist solely of whitespace.");
        return;
      }
      resolvedPassword = password;
    }

    const expiry = buildExpirySeconds(
      publicExpiryPreset,
      publicCustomDuration,
      publicCustomUnit,
    );
    if (expiry.error) {
      setPublicError(expiry.error);
      return;
    }

    const payload: SharePublicPayload = {
      mode: "public",
      folder_id: itemType === "folder" ? itemId : null,
      file_id: itemType === "file" ? itemId : null,
      password: resolvedPassword,
      expires_in: expiry.value,
      allow_download: allowDownload,
    };

    setPublicBusy(true);
    try {
      const res = onSubmitPublic
        ? await onSubmitPublic(payload)
        : await shareDriveItem(payload);
      if (res.share_url) {
        setCreatingNew(false);
        setShareUrl(res.share_url);
        setActiveLink(res.link ?? null);
        setCopied(false);
      } else {
        onClose();
      }
    } catch (err) {
      setPublicError(parseApiError(err, "Could not create public share link."));
    } finally {
      setPublicBusy(false);
    }
  };

  const visibleSearchUsers = searchState.key === searchKey ? searchState.users : [];
  const visibleAccessShares = accessState.key === accessKey ? accessState.shares : [];

  return (
    <ModalShell
      open={open}
      title={`Share "${itemName}"`}
      onClose={onClose}
      maxWidthClass="max-w-lg"
    >
      <div className="max-h-[75vh] space-y-4 overflow-y-auto pr-0.5">
        {/* Mode selector */}
        <div
          role="tablist"
          aria-label="Share mode"
          className="grid grid-cols-2 gap-1.5 rounded-xl border border-line bg-surface p-1"
        >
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
            <Users className="size-3.5 shrink-0" />
            Share with people
          </button>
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
            Public link
          </button>
        </div>

        {mode === "user" ? (
          <div className="space-y-5">
            <form onSubmit={(e) => void handleShareWithUsers(e)} className="space-y-4">
              <p className="text-xs text-ink-muted">
                Share this {itemType} directly with registered DropSpace users. No
                copy is created and recipients&apos; storage quota is never used.
              </p>

              {/* Search input */}
              <div className="space-y-2">
                <label
                  htmlFor="share-user-search"
                  className="text-xs font-semibold text-ink"
                >
                  Add people by username, email, or name
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                  <input
                    id="share-user-search"
                    type="search"
                    value={searchInput}
                    onChange={(e) => {
                      setSearchInput(e.target.value);
                      setUserError("");
                      setUserSuccess("");
                    }}
                    placeholder="Search username or email (min 2 chars)"
                    autoFocus
                    className="w-full rounded-xl border border-line bg-surface py-2.5 pl-10 pr-8 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  />
                  {searchInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput("");
                        setDebouncedQuery("");
                      }}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-ink-muted hover:text-ink"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>

                {/* Selected recipient chips */}
                {selectedRecipients.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {selectedRecipients.map((recipient) => (
                      <span
                        key={recipient.id}
                        className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 py-1 pl-1 pr-2 text-xs font-medium text-ink"
                      >
                        <UserAvatar
                          name={recipient.full_name}
                          username={recipient.username}
                          avatarUrl={recipient.profile_picture}
                          sizeClass="size-5"
                          iconSizeClass="size-3"
                        />
                        <span>@{recipient.username}</span>
                        <button
                          type="button"
                          onClick={() => handleToggleRecipient(recipient)}
                          aria-label={`Remove ${recipient.username}`}
                          className="rounded-full p-0.5 text-ink-muted transition hover:bg-surface hover:text-ink"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {/* Search results dropdown */}
                {debouncedQuery.length >= 2 && (
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-line bg-surface p-1.5">
                    {searchingUsers ? (
                      <div className="flex items-center justify-center gap-2 py-5 text-xs text-ink-muted">
                        <Loader2 className="size-4 animate-spin text-accent" />
                        Searching users…
                      </div>
                    ) : searchState.key === searchKey && searchState.error ? (
                      <p className="px-3 py-4 text-center text-xs text-red-500">
                        {searchState.error}
                      </p>
                    ) : visibleSearchUsers.length === 0 ? (
                      <p className="px-3 py-4 text-center text-xs text-ink-muted">
                        No matching verified users found.
                      </p>
                    ) : (
                      <div className="space-y-1">
                        {visibleSearchUsers.map((candidate) => {
                          const alreadyShared =
                            candidate.has_active_share ||
                            activeRecipientIds.has(candidate.id);
                          const isSelected = selectedIds.has(candidate.id);
                          return (
                            <button
                              key={candidate.id}
                              type="button"
                              disabled={alreadyShared}
                              onClick={() => handleToggleRecipient(candidate)}
                              className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition ${
                                alreadyShared
                                  ? "cursor-not-allowed opacity-60"
                                  : isSelected
                                    ? "bg-accent/15 text-ink"
                                    : "hover:bg-raised"
                              }`}
                            >
                              <UserAvatar
                                name={candidate.full_name}
                                username={candidate.username}
                                avatarUrl={candidate.profile_picture}
                                sizeClass="size-8"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-semibold text-ink">
                                  {candidate.full_name.trim() || candidate.username}
                                  <span className="ml-1.5 font-normal text-ink-muted">
                                    @{candidate.username}
                                  </span>
                                </p>
                                <p className="truncate text-[11px] text-ink-muted">
                                  {candidate.email}
                                </p>
                              </div>
                              {alreadyShared ? (
                                <span className="shrink-0 rounded-full border border-line bg-raised px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                                  Shared
                                </span>
                              ) : isSelected ? (
                                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-accent text-white">
                                  <Check className="size-3" />
                                </span>
                              ) : (
                                <UserPlus className="size-4 shrink-0 text-ink-muted" />
                              )}
                            </button>
                          );
                        })}

                        {searchState.key === searchKey && searchState.hasMore && (
                          <button
                            type="button"
                            onClick={() => void handleLoadMoreUsers()}
                            disabled={loadingMoreUsers}
                            className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-raised py-1.5 text-[11px] font-semibold text-ink transition hover:border-accent/40 disabled:opacity-60"
                          >
                            {loadingMoreUsers && (
                              <Loader2 className="size-3 animate-spin" />
                            )}
                            Load more users
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Permission & optional expiration */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="share-user-permission"
                    className="text-xs font-semibold text-ink"
                  >
                    Permission
                  </label>
                  <select
                    id="share-user-permission"
                    value={permission}
                    onChange={(e) =>
                      setPermission(e.target.value as UserSharePermission)
                    }
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  >
                    <option value="download">View &amp; download</option>
                    <option value="view">View only</option>
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="share-user-expires"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-ink"
                  >
                    <Clock className="size-3.5 text-ink-muted" />
                    Expires <span className="font-normal text-ink-muted">(optional)</span>
                  </label>
                  <select
                    id="share-user-expires"
                    value={userExpiryPreset}
                    onChange={(e) => setUserExpiryPreset(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  >
                    <option value="">Never expires</option>
                    <option value="3600">1 hour</option>
                    <option value="86400">24 hours</option>
                    <option value="604800">7 days</option>
                    <option value="2592000">30 days</option>
                    <option value="custom">Custom…</option>
                  </select>
                </div>
              </div>

              {userExpiryPreset === "custom" && (
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={userCustomDuration}
                    onChange={(e) => setUserCustomDuration(e.target.value)}
                    aria-label="Custom expiration value"
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  />
                  <select
                    value={userCustomUnit}
                    onChange={(e) =>
                      setUserCustomUnit(e.target.value as ExpiryUnit)
                    }
                    aria-label="Custom expiration unit"
                    className="w-32 shrink-0 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  >
                    <option value="minutes">Minutes</option>
                    <option value="hours">Hours</option>
                    <option value="days">Days</option>
                  </select>
                </div>
              )}

              {userError && (
                <p role="alert" className="text-xs font-medium text-red-500">
                  {userError}
                </p>
              )}
              {userSuccess && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <Check className="size-3.5" />
                  {userSuccess}
                </p>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={userBusy}
                  className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={userBusy || selectedRecipients.length === 0}
                  className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-50"
                >
                  {userBusy && <Loader2 className="size-4 animate-spin" />}
                  {selectedRecipients.length > 1
                    ? `Share with ${selectedRecipients.length} people`
                    : "Share"}
                </button>
              </div>
            </form>

            {/* People with access */}
            <div className="border-t border-line pt-4">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  People with access
                  {visibleAccessShares.length > 0 &&
                    ` (${visibleAccessShares.length}${
                      accessState.hasMore ? "+" : ""
                    })`}
                </h3>
                {visibleAccessShares.length > 1 && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeAll()}
                    disabled={revokingAll}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-600 transition hover:bg-red-500/20 disabled:opacity-60 dark:text-red-400"
                  >
                    {revokingAll ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Ban className="size-3" />
                    )}
                    Revoke all
                  </button>
                )}
              </div>

              {loadingAccess ? (
                <div className="flex items-center justify-center py-6 text-ink-muted">
                  <Loader2 className="size-5 animate-spin text-accent" />
                </div>
              ) : accessState.key === accessKey && accessState.error ? (
                <p className="rounded-xl border border-line bg-surface px-3 py-4 text-center text-xs text-red-500">
                  {accessState.error}
                </p>
              ) : visibleAccessShares.length === 0 ? (
                <p className="rounded-xl border border-dashed border-line bg-surface/60 px-3 py-5 text-center text-xs text-ink-muted">
                  Only you have direct access right now.
                </p>
              ) : (
                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
                  {visibleAccessShares.map((share) => {
                    const isUpdating = updatingShareId === share.id;
                    const isRevoking = revokingShareId === share.id;
                    return (
                      <div
                        key={share.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <UserAvatar
                            name={share.recipient.full_name}
                            username={share.recipient.username}
                            avatarUrl={share.recipient.profile_picture}
                            sizeClass="size-8"
                          />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-ink">
                              {share.recipient.full_name.trim() ||
                                share.recipient.username}
                              <span className="ml-1 font-normal text-ink-muted">
                                @{share.recipient.username}
                              </span>
                            </p>
                            <p className="truncate text-[11px] text-ink-muted">
                              Shared {formatShortDate(share.created_at)}
                              {share.expires_at
                                ? ` · Expires ${formatShortDate(share.expires_at)}`
                                : ""}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Permission for ${share.recipient.username}`}
                            value={share.permission}
                            disabled={isUpdating || isRevoking}
                            onChange={(e) =>
                              void handleUpdatePermission(
                                share,
                                e.target.value as UserSharePermission,
                              )
                            }
                            className="rounded-lg border border-line bg-raised px-2 py-1 text-[11px] font-medium text-ink outline-none focus:border-accent disabled:opacity-60"
                          >
                            <option value="download">Download</option>
                            <option value="view">View only</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleRevokeOne(share)}
                            disabled={isRevoking || isUpdating}
                            aria-label={`Revoke access for ${share.recipient.username}`}
                            title="Revoke access"
                            className="inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-600 transition hover:bg-red-500/20 disabled:opacity-60 dark:text-red-400"
                          >
                            {isRevoking ? (
                              <Loader2 className="size-3 animate-spin" />
                            ) : (
                              <Ban className="size-3" />
                            )}
                            Revoke
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {accessState.key === accessKey && accessState.hasMore && (
                    <button
                      type="button"
                      onClick={() => void handleLoadMoreAccess()}
                      disabled={loadingMoreAccess}
                      className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-raised py-1.5 text-[11px] font-semibold text-ink transition hover:border-accent/40 disabled:opacity-60"
                    >
                      {loadingMoreAccess && (
                        <Loader2 className="size-3 animate-spin" />
                      )}
                      Load more people
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Public Link Tab (independent password-protected link sharing) */
          <div className="space-y-4">
            <p className="text-xs text-ink-muted">
              Anyone with the generated link will be able to access this{" "}
              {itemType}.
            </p>

            {shareUrl ? (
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
                      onClick={() => void handleCopyPublicLink()}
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
                        Expires{" "}
                        {new Date(activeLink.expires_at).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                )}

                {publicError && (
                  <p className="text-xs text-red-500">{publicError}</p>
                )}

                <div className="flex justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingNew(true);
                      setShareUrl(null);
                      setActiveLink(null);
                      setCopied(false);
                      setPublicError("");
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
              <form
                onSubmit={(e) => void handlePublicSubmit(e)}
                className="space-y-4"
              >
                <div className="space-y-1.5">
                  <label
                    htmlFor="share-password"
                    className="text-xs font-semibold text-ink"
                  >
                    Password{" "}
                    <span className="font-normal text-ink-muted">(optional)</span>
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
                      placeholder="Optional link password"
                      className="w-full rounded-xl border border-line bg-surface py-2.5 pl-10 pr-10 text-sm text-ink placeholder:text-ink-muted outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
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
                    Expires in{" "}
                    <span className="font-normal text-ink-muted">(optional)</span>
                  </label>
                  <select
                    id="share-expires"
                    value={publicExpiryPreset}
                    onChange={(e) => setPublicExpiryPreset(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                  >
                    <option value="">Never expires</option>
                    <option value="3600">1 hour</option>
                    <option value="86400">24 hours</option>
                    <option value="604800">7 days</option>
                    <option value="2592000">30 days</option>
                    <option value="custom">Custom duration…</option>
                  </select>

                  {publicExpiryPreset === "custom" && (
                    <div className="flex gap-2 pt-1">
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={publicCustomDuration}
                        onChange={(e) =>
                          setPublicCustomDuration(e.target.value)
                        }
                        aria-label="Custom expiration value"
                        className="w-full rounded-xl border border-line bg-surface px-3.5 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-4 focus:ring-accent/15"
                      />
                      <select
                        value={publicCustomUnit}
                        onChange={(e) =>
                          setPublicCustomUnit(e.target.value as ExpiryUnit)
                        }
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

                {publicError && (
                  <p className="text-xs text-red-500">{publicError}</p>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={publicBusy}
                    className="rounded-xl border border-line px-4 py-2 text-sm font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={publicBusy}
                    className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
                  >
                    {publicBusy && <Loader2 className="size-4 animate-spin" />}
                    Create link
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
};
