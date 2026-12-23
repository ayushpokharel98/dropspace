import {
  lazy,
  Suspense,
  useEffect,
  useState,
  type FormEvent,
} from "react";
import axios from "axios";
import {
  AlertTriangle,
  ChevronRight,
  Clock,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderArchive,
  HardDrive,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  UserRound,
} from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router";
import mark from "../assets/logo-mark.png";
import {
  downloadPublicShareFolderZip,
  getPublicShareFileDownloadUrl,
  getPublicShareItem,
  getPublicSharePreviewUrl,
  getPublicShareZipExportStatus,
  startPublicShareZipExport,
  verifyPublicSharePassword,
} from "../../services/DriveService";
import { getFileTypeVisual } from "../../services/fileTypeVisual";
import {
  canPreviewFile,
  formatShortDate,
  getFilePreviewKind,
  getFileSize,
  isSafeInlineNativeMime,
  mergeUniqueById,
} from "../../services/fileUtils";
import type {
  CursorPaginationMeta,
  PublicShareDetailResponse,
  PublicSharedFile,
  PublicSharedFolder,
} from "../../types/Drive";
import { ThemeToggle } from "../components/ThemeToggle";
import { FilePreviewModal } from "../components/drive/DriveModals";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";

const LazyOfficeDocPreview = lazy(
  () => import("../components/drive/OfficeDocPreview"),
);

function unlockStorageKey(token: string): string {
  return `dropspace_share_unlock:${token}`;
}

function readStoredUnlockToken(token: string): string | null {
  try {
    return sessionStorage.getItem(unlockStorageKey(token));
  } catch {
    return null;
  }
}

function saveStoredUnlockToken(token: string, unlockToken: string): void {
  try {
    sessionStorage.setItem(unlockStorageKey(token), unlockToken);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function clearStoredUnlockToken(token: string): void {
  try {
    sessionStorage.removeItem(unlockStorageKey(token));
  } catch {
    // Ignore storage errors.
  }
}

function sanitizeDownloadName(name: string): string {
  let out = "";
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code === 127 || ch === "/" || ch === "\\") {
      out += "_";
    } else {
      out += ch;
    }
  }
  return out.trim() || "folder";
}

function triggerBrowserDownload(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function extractErrorDetail(
  err: unknown,
  fallback: string,
): Promise<{ detail: string; code?: string; status?: number }> {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    let data: unknown = err.response?.data;

    if (data instanceof Blob) {
      try {
        const text = await data.text();
        data = JSON.parse(text);
      } catch {
        return { detail: fallback, status };
      }
    }

    if (data && typeof data === "object") {
      const record = data as {
        detail?: string | string[];
        code?: string;
        password?: string[];
      };
      const rawDetail = record.detail ?? record.password;
      const detail = Array.isArray(rawDetail)
        ? rawDetail[0]
        : typeof rawDetail === "string"
          ? rawDetail
          : fallback;
      return { detail: detail || fallback, code: record.code, status };
    }

    return { detail: fallback, status };
  }

  return { detail: fallback };
}

interface SharerAvatarProps {
  username: string;
  avatarUrl: string | null;
}

const SharerAvatar = ({ username, avatarUrl }: SharerAvatarProps) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (avatarUrl && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={username}
        onError={() => setImgFailed(true)}
        className="size-7 rounded-full border border-line object-cover"
      />
    );
  }

  return (
    <span className="grid size-7 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white">
      <UserRound className="size-3.5" />
    </span>
  );
};

export const PublicSharedItem = () => {
  const { token = "" } = useParams();
  return <PublicSharedItemContent key={token} token={token} />;
};

const PublicSharedItemContent = ({ token }: { token: string }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeFolderId = searchParams.get("folder") || undefined;

  const { isAuthenticated } = useAuth();
  const { error: showError, success } = useToast();

  const [unlockToken, setUnlockToken] = useState<string | null>(() =>
    token ? readStoredUnlockToken(token) : null,
  );
  const [shareState, setShareState] = useState<{
    key: string;
    data: PublicShareDetailResponse | null;
    error: string | null;
  }>({ key: "", data: null, error: null });

  // Password gate state
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [passwordError, setPasswordError] = useState("");

  // Single file inline preview state
  const [singlePreviewState, setSinglePreviewState] = useState<{
    key: string;
    url: string | null;
    error: string | null;
  }>({ key: "", url: null, error: null });

  // Folder browsing & modal preview state
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [downloadingZipId, setDownloadingZipId] = useState<string | null>(null);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(
    null,
  );
  const [modalFile, setModalFile] = useState<PublicSharedFile | null>(null);
  const [modalPreviewUrl, setModalPreviewUrl] = useState<string | null>(null);
  const [extraPagination, setExtraPagination] = useState<{
    key: string;
    extraFolders: PublicSharedFolder[];
    foldersMeta: CursorPaginationMeta | null;
    extraFiles: PublicSharedFile[];
    filesMeta: CursorPaginationMeta | null;
  }>({
    key: "",
    extraFolders: [],
    foldersMeta: null,
    extraFiles: [],
    filesMeta: null,
  });
  const [loadingMoreFolders, setLoadingMoreFolders] = useState(false);
  const [loadingMoreFiles, setLoadingMoreFiles] = useState(false);

  const shareRequestKey = `${token}:${activeFolderId ?? ""}:${unlockToken ?? ""}`;
  const isCurrentShareLoaded = shareState.key === shareRequestKey;
  const shareData = isCurrentShareLoaded ? shareState.data : null;
  const fatalError = !token
    ? "This share link is invalid."
    : isCurrentShareLoaded
      ? shareState.error
      : null;
  const loading = Boolean(token) && !isCurrentShareLoaded;

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    getPublicShareItem(token, {
      folderId: activeFolderId,
      unlockToken,
    })
      .then((data) => {
        if (cancelled) return;
        setShareState({ key: shareRequestKey, data, error: null });
      })
      .catch(async (err) => {
        if (cancelled) return;
        const info = await extractErrorDetail(
          err,
          "This share link is invalid, expired, or has been revoked.",
        );
        if (cancelled) return;
        if (info.status === 403 && info.code === "password_required") {
          clearStoredUnlockToken(token);
          setUnlockToken(null);
          return;
        }
        if (info.status === 404 && activeFolderId) {
          setSearchParams({}, { replace: true });
          showError("That subfolder is no longer available.");
          return;
        }
        setShareState({ key: shareRequestKey, data: null, error: info.detail });
      });

    return () => {
      cancelled = true;
    };
  }, [token, activeFolderId, unlockToken, shareRequestKey, setSearchParams, showError]);

  const singleFileForPreview =
    shareData && shareData.unlocked && shareData.item_type === "file"
      ? shareData.file ?? null
      : null;
  const singleFileIsPreviewable = singleFileForPreview
    ? canPreviewFile(singleFileForPreview.name, singleFileForPreview.mime_type)
    : false;
  const previewRequestKey = singleFileForPreview
    ? `${token}:${singleFileForPreview.id}:${unlockToken ?? ""}`
    : "";
  const isCurrentPreviewLoaded = singlePreviewState.key === previewRequestKey;
  const singlePreviewUrl =
    singleFileIsPreviewable && isCurrentPreviewLoaded
      ? singlePreviewState.url
      : null;
  const singlePreviewError =
    singleFileIsPreviewable && isCurrentPreviewLoaded
      ? singlePreviewState.error
      : null;
  const singlePreviewLoading =
    Boolean(singleFileForPreview) &&
    singleFileIsPreviewable &&
    !isCurrentPreviewLoaded;

  // Load inline preview automatically for a shared single file
  useEffect(() => {
    if (!token || !singleFileForPreview || !singleFileIsPreviewable) {
      return;
    }

    let cancelled = false;
    const requestInline = isSafeInlineNativeMime(singleFileForPreview.mime_type);
    getPublicSharePreviewUrl(token, {
      inline: requestInline,
      unlockToken,
    })
      .then((res) => {
        if (cancelled) return;
        setSinglePreviewState({
          key: previewRequestKey,
          url: res.url,
          error: null,
        });
      })
      .catch(async (err) => {
        if (cancelled) return;
        const info = await extractErrorDetail(
          err,
          "Could not load file preview.",
        );
        if (cancelled) return;
        if (info.status === 403 && info.code === "password_required") {
          clearStoredUnlockToken(token);
          setUnlockToken(null);
          return;
        }
        setSinglePreviewState({
          key: previewRequestKey,
          url: null,
          error: info.detail,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    token,
    singleFileForPreview,
    singleFileIsPreviewable,
    unlockToken,
    previewRequestKey,
  ]);

  const handleUnlockSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token) return;
    if (!password) {
      setPasswordError("Please enter the password.");
      return;
    }

    setVerifying(true);
    setPasswordError("");
    try {
      const res = await verifyPublicSharePassword(token, password, {
        folderId: activeFolderId,
      });
      saveStoredUnlockToken(token, res.unlock_token);
      const nextKey = `${token}:${activeFolderId ?? ""}:${res.unlock_token}`;
      setShareState({ key: nextKey, data: res, error: null });
      setUnlockToken(res.unlock_token);
      setPassword("");
    } catch (err) {
      const info = await extractErrorDetail(
        err,
        "Incorrect password. Please try again.",
      );
      setPasswordError(info.detail);
    } finally {
      setVerifying(false);
    }
  };

  const handleDownloadFile = async (file: PublicSharedFile) => {
    if (!token || !shareData?.link.allow_download) return;
    setDownloadingFileId(file.id);
    try {
      const res = await getPublicShareFileDownloadUrl(token, {
        fileId: shareData.item_type === "folder" ? file.id : undefined,
        unlockToken,
      });
      triggerBrowserDownload(res.url, res.filename);
    } catch (err) {
      const info = await extractErrorDetail(err, "Could not download file.");
      if (info.status === 403 && info.code === "password_required") {
        clearStoredUnlockToken(token);
        setUnlockToken(null);
        return;
      }
      showError(info.detail);
    } finally {
      setDownloadingFileId(null);
    }
  };

  const handleDownloadFolderZip = async (folder: PublicSharedFolder) => {
    if (!token || !shareData?.link.allow_download) return;
    setDownloadingZipId(folder.id);
    const isRootFolder = shareData.root_folder?.id === folder.id;
    const safeName = sanitizeDownloadName(folder.name);
    try {
      const blob = await downloadPublicShareFolderZip(token, {
        folderId: isRootFolder ? undefined : folder.id,
        unlockToken,
      });
      const blobUrl = URL.createObjectURL(blob);
      triggerBrowserDownload(blobUrl, `${safeName}.zip`);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      success(`Downloaded "${safeName}.zip"`);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 413) {
        // Large folder: switch to async background ZIP export + presigned RustFS URL
        try {
          const created = await startPublicShareZipExport(token, {
            folderId: isRootFolder ? undefined : folder.id,
            unlockToken,
          });
          success("Preparing large folder ZIP in background…");
          for (let attempt = 0; attempt < 150; attempt += 1) {
            await new Promise((r) => setTimeout(r, 2000));
            const statusRes = await getPublicShareZipExportStatus(
              token,
              created.job_id,
              { unlockToken },
            );
            if (statusRes.status === "ready" && statusRes.download_url) {
              triggerBrowserDownload(
                statusRes.download_url,
                statusRes.filename || `${safeName}.zip`,
              );
              success(`Ready! Downloading "${statusRes.filename || `${safeName}.zip`}"`);
              return;
            }
            if (statusRes.status === "failed" || statusRes.status === "expired") {
              showError(statusRes.error || "ZIP export failed.");
              return;
            }
          }
          showError("ZIP export timed out. Please try again.");
          return;
        } catch (asyncErr) {
          const info = await extractErrorDetail(
            asyncErr,
            "Could not start background ZIP export.",
          );
          showError(info.detail);
          return;
        }
      }
      const info = await extractErrorDetail(
        err,
        "Could not prepare folder ZIP download.",
      );
      if (info.status === 403 && info.code === "password_required") {
        clearStoredUnlockToken(token);
        setUnlockToken(null);
        return;
      }
      showError(info.detail);
    } finally {
      setDownloadingZipId(null);
    }
  };

  const handleOpenFolderFile = async (file: PublicSharedFile) => {
    if (!token || !shareData) return;
    if (!canPreviewFile(file.name, file.mime_type)) {
      if (shareData.link.allow_download) {
        await handleDownloadFile(file);
      } else {
        showError(
          "Preview is not available for this file type and downloads are disabled.",
        );
      }
      return;
    }

    setModalFile(file);
    setModalPreviewUrl(null);
    try {
      const requestInline = isSafeInlineNativeMime(file.mime_type);
      const res = await getPublicSharePreviewUrl(token, {
        fileId: file.id,
        inline: requestInline,
        unlockToken,
      });
      setModalPreviewUrl(res.url);
    } catch (err) {
      setModalFile(null);
      const info = await extractErrorDetail(err, "Could not load file preview.");
      if (info.status === 403 && info.code === "password_required") {
        clearStoredUnlockToken(token);
        setUnlockToken(null);
        return;
      }
      showError(info.detail);
    }
  };

  const navigateToFolder = (folderId: string) => {
    if (shareData?.root_folder?.id === folderId) {
      setSearchParams({});
    } else {
      setSearchParams({ folder: folderId });
    }
  };

  const activeExtra =
    extraPagination.key === shareRequestKey ? extraPagination : null;
  const currentFoldersMeta =
    activeExtra?.foldersMeta ?? shareData?.pagination?.folders ?? null;
  const currentFilesMeta =
    activeExtra?.filesMeta ?? shareData?.pagination?.files ?? null;

  const handleLoadMoreFolders = async () => {
    const cursor = currentFoldersMeta?.next_cursor;
    if (!token || !cursor || loadingMoreFolders) return;
    setLoadingMoreFolders(true);
    try {
      const res = await getPublicShareItem(token, {
        folderId: activeFolderId,
        unlockToken,
        target: "folders",
        foldersCursor: cursor,
      });
      const incoming = res.folders ?? [];
      const nextMeta = res.pagination?.folders ?? null;
      setExtraPagination((prev) => {
        const same = prev.key === shareRequestKey;
        return {
          key: shareRequestKey,
          extraFolders: mergeUniqueById(
            same ? prev.extraFolders : [],
            incoming,
          ),
          foldersMeta: nextMeta,
          extraFiles: same ? prev.extraFiles : [],
          filesMeta: same ? prev.filesMeta : null,
        };
      });
    } catch (err) {
      const info = await extractErrorDetail(
        err,
        "Failed to load more folders.",
      );
      if (info.status === 403 && info.code === "password_required") {
        clearStoredUnlockToken(token);
        setUnlockToken(null);
        return;
      }
      showError(info.detail);
    } finally {
      setLoadingMoreFolders(false);
    }
  };

  const handleLoadMoreFiles = async () => {
    const cursor = currentFilesMeta?.next_cursor;
    if (!token || !cursor || loadingMoreFiles) return;
    setLoadingMoreFiles(true);
    try {
      const res = await getPublicShareItem(token, {
        folderId: activeFolderId,
        unlockToken,
        target: "files",
        filesCursor: cursor,
      });
      const incoming = res.files ?? [];
      const nextMeta = res.pagination?.files ?? null;
      setExtraPagination((prev) => {
        const same = prev.key === shareRequestKey;
        return {
          key: shareRequestKey,
          extraFolders: same ? prev.extraFolders : [],
          foldersMeta: same ? prev.foldersMeta : null,
          extraFiles: mergeUniqueById(same ? prev.extraFiles : [], incoming),
          filesMeta: nextMeta,
        };
      });
    } catch (err) {
      const info = await extractErrorDetail(err, "Failed to load more files.");
      if (info.status === 403 && info.code === "password_required") {
        clearStoredUnlockToken(token);
        setUnlockToken(null);
        return;
      }
      showError(info.detail);
    } finally {
      setLoadingMoreFiles(false);
    }
  };

  const link = shareData?.link;
  const allowDownload = Boolean(link?.allow_download);
  const singleFile = shareData?.file;
  const singlePreviewKind = singleFile
    ? getFilePreviewKind(singleFile.name, singleFile.mime_type)
    : null;
  const resolvedSinglePdfUrl =
    singlePreviewUrl && !allowDownload && !singlePreviewUrl.includes("#")
      ? `${singlePreviewUrl}#toolbar=0&navpanes=0`
      : singlePreviewUrl;

  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      {/* Public Top Bar */}
      <header className="sticky top-0 z-40 flex h-16 items-center justify-between gap-4 border-b border-line bg-canvas/85 px-4 backdrop-blur-xl sm:px-6">
        <Link
          to={isAuthenticated ? "/" : "/login"}
          className="flex shrink-0 items-center gap-2.5"
          aria-label="DropSpace home"
        >
          <img src={mark} alt="" className="h-8 w-auto" />
          <span className="text-lg font-bold tracking-tight">DropSpace</span>
        </Link>

        <div className="flex items-center gap-2">
          <ThemeToggle />
          {isAuthenticated ? (
            <Link
              to="/myfiles"
              className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-3.5 py-2 text-xs font-semibold text-white shadow-md shadow-brand-blue/20 transition hover:brightness-110 sm:text-sm"
            >
              <HardDrive className="size-4" />
              <span className="hidden sm:inline">Open My Drive</span>
            </Link>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/login"
                className="rounded-xl border border-line bg-raised px-3.5 py-2 text-xs font-semibold text-ink transition hover:bg-surface sm:text-sm"
              >
                Sign in
              </Link>
              <Link
                to="/signup"
                className="hidden rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-3.5 py-2 text-xs font-semibold text-white shadow-md shadow-brand-blue/20 transition hover:brightness-110 sm:inline-flex sm:text-sm"
              >
                Create account
              </Link>
            </div>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 sm:px-6 sm:py-8">
        {loading ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-24 text-ink-muted">
            <Loader2 className="size-8 animate-spin text-accent" />
            <p className="text-sm">Loading shared item…</p>
          </div>
        ) : fatalError || !shareData || !link ? (
          <div className="flex flex-1 items-center justify-center py-16">
            <div className="w-full max-w-md rounded-3xl border border-line bg-raised p-8 text-center shadow-xl shadow-black/5">
              <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-red-500/10 text-red-500">
                <AlertTriangle className="size-7" />
              </span>
              <h1 className="mt-5 text-xl font-bold text-ink">
                Share link unavailable
              </h1>
              <p className="mt-2 text-sm text-ink-muted">
                {fatalError ||
                  "This link may have expired, been revoked, or the shared item may have been removed."}
              </p>
              <div className="mt-6 flex justify-center gap-2">
                <Link
                  to={isAuthenticated ? "/myfiles" : "/login"}
                  className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-2.5 text-sm font-semibold text-white shadow-md hover:brightness-110"
                >
                  {isAuthenticated ? "Go to My Drive" : "Go to Sign in"}
                </Link>
              </div>
            </div>
          </div>
        ) : shareData.requires_password && !shareData.unlocked ? (
          <div className="flex flex-1 items-center justify-center py-12">
            <div className="w-full max-w-md rounded-3xl border border-line bg-raised p-7 shadow-xl shadow-black/5 sm:p-8">
              <div className="flex flex-col items-center text-center">
                <span className="grid size-14 place-items-center rounded-2xl bg-accent/10 text-accent">
                  <Lock className="size-7" />
                </span>
                <h1 className="mt-4 text-xl font-bold text-ink">
                  Protected {shareData.item_type === "folder" ? "folder" : "file"}
                </h1>
                <div className="mt-2.5 flex items-center gap-2 text-sm text-ink-muted">
                  <SharerAvatar
                    username={link.shared_by}
                    avatarUrl={link.shared_by_profile_picture}
                  />
                  <span>
                    <span className="font-semibold text-ink">
                      @{link.shared_by}
                    </span>{" "}
                    protected this link with a password
                  </span>
                </div>
              </div>

              <form onSubmit={(e) => void handleUnlockSubmit(e)} className="mt-6 space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="shared-link-password"
                    className="text-xs font-semibold text-ink"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-ink-muted">
                      <Lock className="size-4" />
                    </span>
                    <input
                      id="shared-link-password"
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (passwordError) setPasswordError("");
                      }}
                      placeholder="Enter link password"
                      autoFocus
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
                  {passwordError && (
                    <p role="alert" className="text-xs font-medium text-red-500">
                      {passwordError}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={verifying}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-brand-blue/20 transition hover:brightness-110 disabled:opacity-60"
                >
                  {verifying && <Loader2 className="size-4 animate-spin" />}
                  Unlock
                </button>
              </form>
            </div>
          </div>
        ) : shareData.item_type === "file" && singleFile ? (
          (() => {
            const { Icon, color } = getFileTypeVisual(
              singleFile.name,
              singleFile.mime_type,
            );
            const previewable = canPreviewFile(
              singleFile.name,
              singleFile.mime_type,
            );
            return (
              <div className="flex flex-1 flex-col gap-5">
                {/* File Header Card */}
                <div className="flex flex-col gap-4 rounded-2xl border border-line bg-raised p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between sm:p-5">
                  <div className="flex min-w-0 items-center gap-4">
                    <span
                      className={`grid size-12 shrink-0 place-items-center rounded-2xl ${color}`}
                    >
                      <Icon className="size-6" />
                    </span>
                    <div className="min-w-0">
                      <h1 className="truncate text-lg font-bold text-ink sm:text-xl">
                        {singleFile.name}
                      </h1>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                        <span className="inline-flex items-center gap-1.5">
                          <SharerAvatar
                            username={link.shared_by}
                            avatarUrl={link.shared_by_profile_picture}
                          />
                          Shared by{" "}
                          <span className="font-semibold text-ink">
                            @{link.shared_by}
                          </span>
                        </span>
                        <span>• {getFileSize(singleFile.size)}</span>
                        <span>• Modified {formatShortDate(singleFile.updated_at)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {link.expires_at && (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-muted">
                        <Clock className="size-3.5" />
                        Expires {formatShortDate(link.expires_at)}
                      </span>
                    )}

                    {allowDownload ? (
                      <button
                        type="button"
                        onClick={() => void handleDownloadFile(singleFile)}
                        disabled={downloadingFileId === singleFile.id}
                        className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-brand-blue/20 transition hover:brightness-110 disabled:opacity-60"
                      >
                        {downloadingFileId === singleFile.id ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Download className="size-4" />
                        )}
                        Download
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                        <Eye className="size-3.5" />
                        View only
                      </span>
                    )}
                  </div>
                </div>

                {/* Inline Preview Stage */}
                <div
                  className={`flex min-h-[58vh] flex-1 items-center justify-center overflow-auto rounded-2xl border border-line bg-raised shadow-xs ${
                    singlePreviewKind === "office" ? "p-0" : "p-4 sm:p-6"
                  }`}
                >
                  {!previewable ? (
                    <div className="flex max-w-md flex-col items-center gap-3 text-center">
                      <span
                        className={`grid size-16 place-items-center rounded-2xl ${color}`}
                      >
                        <Icon className="size-8" />
                      </span>
                      <h2 className="text-base font-semibold text-ink">
                        Preview is not available for this file type
                      </h2>
                      <p className="text-sm text-ink-muted">
                        {allowDownload
                          ? "Download the file to open it on your device."
                          : "Downloads have been disabled by the owner for this share link."}
                      </p>
                      {allowDownload && (
                        <button
                          type="button"
                          onClick={() => void handleDownloadFile(singleFile)}
                          disabled={downloadingFileId === singleFile.id}
                          className="mt-2 inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-2.5 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
                        >
                          <Download className="size-4" />
                          Download file
                        </button>
                      )}
                    </div>
                  ) : singlePreviewLoading ? (
                    <div className="flex flex-col items-center gap-2 text-ink-muted">
                      <Loader2 className="size-7 animate-spin text-accent" />
                      <span className="text-sm">Loading preview…</span>
                    </div>
                  ) : singlePreviewError || !singlePreviewUrl ? (
                    <div className="flex max-w-md flex-col items-center gap-3 text-center">
                      <span className="grid size-12 place-items-center rounded-2xl bg-amber-500/15 text-amber-500">
                        <AlertTriangle className="size-6" />
                      </span>
                      <p className="text-sm font-semibold text-ink">
                        Could not load preview
                      </p>
                      <p className="text-xs text-ink-muted">
                        {singlePreviewError || "Please try again in a moment."}
                      </p>
                    </div>
                  ) : singlePreviewKind === "image" ? (
                    <img
                      src={singlePreviewUrl}
                      alt={singleFile.name}
                      draggable={allowDownload}
                      onContextMenu={
                        !allowDownload ? (e) => e.preventDefault() : undefined
                      }
                      className="max-h-[70vh] w-auto rounded-xl object-contain"
                    />
                  ) : singlePreviewKind === "video" ? (
                    <video
                      src={singlePreviewUrl}
                      controls
                      controlsList={!allowDownload ? "nodownload" : undefined}
                      onContextMenu={
                        !allowDownload ? (e) => e.preventDefault() : undefined
                      }
                      className="max-h-[70vh] w-full rounded-xl"
                    />
                  ) : singlePreviewKind === "audio" ? (
                    <audio
                      src={singlePreviewUrl}
                      controls
                      controlsList={!allowDownload ? "nodownload" : undefined}
                      onContextMenu={
                        !allowDownload ? (e) => e.preventDefault() : undefined
                      }
                      className="w-full max-w-lg"
                    />
                  ) : singlePreviewKind === "pdf" ? (
                    <iframe
                      src={resolvedSinglePdfUrl ?? singlePreviewUrl}
                      title={singleFile.name}
                      sandbox="allow-same-origin"
                      className="h-[72vh] w-full rounded-xl border-0"
                    />
                  ) : singlePreviewKind === "office" ? (
                    <Suspense
                      fallback={
                        <div className="flex h-[68vh] w-full flex-col items-center justify-center gap-2 text-ink-muted">
                          <Loader2 className="size-6 animate-spin text-accent" />
                          <span className="text-xs">
                            Loading document viewer…
                          </span>
                        </div>
                      }
                    >
                      <LazyOfficeDocPreview
                        url={singlePreviewUrl}
                        filename={singleFile.name}
                        allowDownload={allowDownload}
                        onDownload={
                          allowDownload
                            ? () => void handleDownloadFile(singleFile)
                            : undefined
                        }
                      />
                    </Suspense>
                  ) : null}
                </div>
              </div>
            );
          })()
        ) : (
          (() => {
            const currentFolder = shareData.folder;
            const breadcrumbs = shareData.breadcrumbs ?? [];
            const folders = mergeUniqueById(
              shareData.folders ?? [],
              activeExtra?.extraFolders ?? [],
            );
            const files = mergeUniqueById(
              shareData.files ?? [],
              activeExtra?.extraFiles ?? [],
            );
            const foldersHasMore = Boolean(currentFoldersMeta?.has_more);
            const filesHasMore = Boolean(currentFilesMeta?.has_more);
            const isPreparingCurrentZip =
              Boolean(currentFolder) && downloadingZipId === currentFolder?.id;

            return (
              <div className="flex flex-1 flex-col gap-5">
                {/* Folder Header Card */}
                <div className="flex flex-col gap-4 rounded-2xl border border-line bg-raised p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between sm:p-5">
                  <div className="min-w-0">
                    <nav
                      aria-label="Breadcrumb"
                      className="flex flex-wrap items-center gap-1.5 text-sm"
                    >
                      {breadcrumbs.map((crumb, idx) => {
                        const isLast = idx === breadcrumbs.length - 1;
                        return (
                          <span
                            key={crumb.id}
                            className="flex items-center gap-1.5"
                          >
                            {idx > 0 && (
                              <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                            )}
                            {isLast ? (
                              <span className="inline-flex items-center gap-2 text-lg font-bold text-ink">
                                <Folder className="size-5 text-accent fill-accent/20" />
                                {crumb.name}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => navigateToFolder(crumb.id)}
                                className="rounded-lg px-2 py-1 font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
                              >
                                {crumb.name}
                              </button>
                            )}
                          </span>
                        );
                      })}
                    </nav>

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                      <span className="inline-flex items-center gap-1.5">
                        <SharerAvatar
                          username={link.shared_by}
                          avatarUrl={link.shared_by_profile_picture}
                        />
                        Shared by{" "}
                        <span className="font-semibold text-ink">
                          @{link.shared_by}
                        </span>
                      </span>
                      <span>
                        • {folders.length}
                        {foldersHasMore ? "+" : ""} folder
                        {folders.length === 1 && !foldersHasMore ? "" : "s"},{" "}
                        {files.length}
                        {filesHasMore ? "+" : ""} file
                        {files.length === 1 && !filesHasMore ? "" : "s"}
                      </span>
                      {link.expires_at && (
                        <span className="inline-flex items-center gap-1">
                          • <Clock className="size-3.5" /> Expires{" "}
                          {formatShortDate(link.expires_at)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {allowDownload && currentFolder ? (
                      <button
                        type="button"
                        onClick={() => void handleDownloadFolderZip(currentFolder)}
                        disabled={isPreparingCurrentZip}
                        className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md shadow-brand-blue/20 transition hover:brightness-110 disabled:opacity-60"
                      >
                        {isPreparingCurrentZip ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <FolderArchive className="size-4" />
                        )}
                        {isPreparingCurrentZip
                          ? "Preparing ZIP…"
                          : "Download as ZIP"}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                        <Eye className="size-3.5" />
                        View only
                      </span>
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

                {/* Folder Contents */}
                {folders.length === 0 && files.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
                    <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
                      <Folder className="size-8" />
                    </span>
                    <h2 className="mt-4 text-lg font-semibold text-ink">
                      This folder is empty
                    </h2>
                    <p className="mt-1 text-sm text-ink-muted">
                      There are no files or subfolders to display here.
                    </p>
                  </div>
                ) : viewMode === "list" ? (
                  <div className="space-y-3">
                    <div className="overflow-hidden rounded-2xl border border-line bg-raised">
                    <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3 border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-muted sm:grid-cols-[minmax(0,1fr)_100px_120px_96px]">
                      <span>Name</span>
                      <span className="hidden sm:block">Size</span>
                      <span className="hidden md:block">Modified</span>
                      <span className="text-right">Actions</span>
                    </div>

                    <div className="divide-y divide-line">
                      {folders.map((folder) => {
                        const busyZip = downloadingZipId === folder.id;
                        return (
                          <div
                            key={folder.id}
                            className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-3 px-4 py-3 text-sm transition hover:bg-surface sm:grid-cols-[minmax(0,1fr)_100px_120px_96px]"
                          >
                            <button
                              type="button"
                              onClick={() => navigateToFolder(folder.id)}
                              className="flex min-w-0 items-center gap-3 text-left font-medium text-ink"
                            >
                              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                                <Folder className="size-4.5 fill-accent/20" />
                              </span>
                              <span className="truncate">{folder.name}</span>
                            </button>
                            <span className="hidden text-xs text-ink-muted sm:block">
                              —
                            </span>
                            <span className="hidden text-xs text-ink-muted md:block">
                              {formatShortDate(folder.updated_at)}
                            </span>
                            <div className="flex items-center justify-end gap-1">
                              {allowDownload && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleDownloadFolderZip(folder)
                                  }
                                  disabled={busyZip}
                                  aria-label={`Download ${folder.name} as ZIP`}
                                  title="Download as ZIP"
                                  className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-accent disabled:opacity-50"
                                >
                                  {busyZip ? (
                                    <Loader2 className="size-4 animate-spin" />
                                  ) : (
                                    <FolderArchive className="size-4" />
                                  )}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}

                      {files.map((file) => {
                        const { Icon, color } = getFileTypeVisual(
                          file.name,
                          file.mime_type,
                        );
                        const previewable = canPreviewFile(
                          file.name,
                          file.mime_type,
                        );
                        const busyDl = downloadingFileId === file.id;
                        return (
                          <div
                            key={file.id}
                            className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-3 px-4 py-3 text-sm transition hover:bg-surface sm:grid-cols-[minmax(0,1fr)_100px_120px_96px]"
                          >
                            <button
                              type="button"
                              onClick={() => void handleOpenFolderFile(file)}
                              className="flex min-w-0 items-center gap-3 text-left"
                            >
                              <span
                                className={`grid size-9 shrink-0 place-items-center rounded-xl ${color}`}
                              >
                                <Icon className="size-4.5" />
                              </span>
                              <span className="truncate font-medium text-ink">
                                {file.name}
                              </span>
                            </button>
                            <span className="hidden text-xs text-ink-muted sm:block">
                              {getFileSize(file.size)}
                            </span>
                            <span className="hidden text-xs text-ink-muted md:block">
                              {formatShortDate(file.updated_at)}
                            </span>
                            <div className="flex items-center justify-end gap-1">
                              {previewable && (
                                <button
                                  type="button"
                                  onClick={() => void handleOpenFolderFile(file)}
                                  aria-label={`Preview ${file.name}`}
                                  title="Preview"
                                  className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-accent"
                                >
                                  <Eye className="size-4" />
                                </button>
                              )}
                              {allowDownload && (
                                <button
                                  type="button"
                                  onClick={() => void handleDownloadFile(file)}
                                  disabled={busyDl}
                                  aria-label={`Download ${file.name}`}
                                  title="Download"
                                  className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-accent disabled:opacity-50"
                                >
                                  {busyDl ? (
                                    <Loader2 className="size-4 animate-spin" />
                                  ) : (
                                    <Download className="size-4" />
                                  )}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    </div>

                    {(foldersHasMore || filesHasMore) && (
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {foldersHasMore && (
                          <button
                            type="button"
                            onClick={() => void handleLoadMoreFolders()}
                            disabled={loadingMoreFolders}
                            className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
                          >
                            {loadingMoreFolders && (
                              <Loader2 className="size-3.5 animate-spin" />
                            )}
                            Load more folders
                          </button>
                        )}
                        {filesHasMore && (
                          <button
                            type="button"
                            onClick={() => void handleLoadMoreFiles()}
                            disabled={loadingMoreFiles}
                            className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
                          >
                            {loadingMoreFiles && (
                              <Loader2 className="size-3.5 animate-spin" />
                            )}
                            Load more files
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-6">
                    {folders.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                          Folders ({folders.length}
                          {foldersHasMore ? "+" : ""})
                        </h2>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                          {folders.map((folder) => {
                            const busyZip = downloadingZipId === folder.id;
                            return (
                              <div
                                key={folder.id}
                                className="group flex items-center justify-between gap-2 rounded-2xl border border-line bg-raised p-3.5 transition hover:border-accent/40 hover:bg-surface"
                              >
                                <button
                                  type="button"
                                  onClick={() => navigateToFolder(folder.id)}
                                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                                >
                                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent/10 text-accent">
                                    <Folder className="size-5 fill-accent/20" />
                                  </span>
                                  <span className="truncate text-sm font-semibold text-ink">
                                    {folder.name}
                                  </span>
                                </button>
                                {allowDownload && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleDownloadFolderZip(folder)
                                    }
                                    disabled={busyZip}
                                    aria-label={`Download ${folder.name} as ZIP`}
                                    title="Download as ZIP"
                                    className="rounded-lg p-1.5 text-ink-muted transition hover:bg-canvas hover:text-accent disabled:opacity-50"
                                  >
                                    {busyZip ? (
                                      <Loader2 className="size-4 animate-spin" />
                                    ) : (
                                      <FolderArchive className="size-4" />
                                    )}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        {foldersHasMore && (
                          <div className="flex justify-center pt-1">
                            <button
                              type="button"
                              onClick={() => void handleLoadMoreFolders()}
                              disabled={loadingMoreFolders}
                              className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
                            >
                              {loadingMoreFolders && (
                                <Loader2 className="size-3.5 animate-spin" />
                              )}
                              Load more folders
                            </button>
                          </div>
                        )}
                      </section>
                    )}

                    {files.length > 0 && (
                      <section className="space-y-3">
                        <h2 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                          Files ({files.length}
                          {filesHasMore ? "+" : ""})
                        </h2>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                          {files.map((file) => {
                            const { Icon, color } = getFileTypeVisual(
                              file.name,
                              file.mime_type,
                            );
                            const previewable = canPreviewFile(
                              file.name,
                              file.mime_type,
                            );
                            const busyDl = downloadingFileId === file.id;
                            return (
                              <div
                                key={file.id}
                                className="flex flex-col justify-between gap-3 rounded-2xl border border-line bg-raised p-4 transition hover:border-accent/40 hover:bg-surface"
                              >
                                <button
                                  type="button"
                                  onClick={() => void handleOpenFolderFile(file)}
                                  className="flex flex-col items-start gap-3 text-left"
                                >
                                  <span
                                    className={`grid size-12 place-items-center rounded-2xl ${color}`}
                                  >
                                    <Icon className="size-6" />
                                  </span>
                                  <div className="w-full min-w-0">
                                    <p className="truncate text-sm font-semibold text-ink">
                                      {file.name}
                                    </p>
                                    <p className="mt-0.5 text-xs text-ink-muted">
                                      {getFileSize(file.size)} •{" "}
                                      {formatShortDate(file.updated_at)}
                                    </p>
                                  </div>
                                </button>

                                <div className="flex items-center justify-end gap-1.5 border-t border-line pt-2.5">
                                  {previewable && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleOpenFolderFile(file)
                                      }
                                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs font-medium text-ink transition hover:border-accent/40 hover:text-accent"
                                    >
                                      <Eye className="size-3.5" />
                                      Preview
                                    </button>
                                  )}
                                  {allowDownload && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleDownloadFile(file)
                                      }
                                      disabled={busyDl}
                                      className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-white transition hover:brightness-110 disabled:opacity-50"
                                    >
                                      {busyDl ? (
                                        <Loader2 className="size-3.5 animate-spin" />
                                      ) : (
                                        <Download className="size-3.5" />
                                      )}
                                      Download
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {filesHasMore && (
                          <div className="flex justify-center pt-1">
                            <button
                              type="button"
                              onClick={() => void handleLoadMoreFiles()}
                              disabled={loadingMoreFiles}
                              className="inline-flex items-center gap-2 rounded-xl border border-line bg-raised px-4 py-2 text-xs font-semibold text-ink transition hover:border-accent/40 hover:bg-surface disabled:opacity-60"
                            >
                              {loadingMoreFiles && (
                                <Loader2 className="size-3.5 animate-spin" />
                              )}
                              Load more files
                            </button>
                          </div>
                        )}
                      </section>
                    )}
                  </div>
                )}
              </div>
            );
          })()
        )}
      </main>

      <FilePreviewModal
        open={Boolean(modalFile)}
        filename={modalFile?.name ?? ""}
        mimeType={modalFile?.mime_type ?? ""}
        previewUrl={modalPreviewUrl}
        allowDownload={allowDownload}
        onDownload={
          allowDownload && modalFile
            ? () => void handleDownloadFile(modalFile)
            : undefined
        }
        onClose={() => {
          setModalFile(null);
          setModalPreviewUrl(null);
        }}
      />
    </div>
  );
};

export default PublicSharedItem;
