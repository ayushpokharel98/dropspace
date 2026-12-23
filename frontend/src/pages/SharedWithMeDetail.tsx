import { lazy, Suspense, useEffect, useState } from "react";
import axios from "axios";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  Clock,
  Download,
  Eye,
  Folder,
  FolderArchive,
  LayoutGrid,
  List,
  Loader2,
  Search,
  X,
} from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router";
import {
  downloadSharedWithMeFolderZip,
  getSharedWithMeDownloadUrl,
  getSharedWithMeItemDetail,
  getSharedWithMePreviewUrl,
  getSharedWithMeZipExportStatus,
  startSharedWithMeZipExport,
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
  PublicSharedFile,
  PublicSharedFolder,
  SharedWithMeItemDetailResponse,
} from "../../types/Drive";
import { FilePreviewModal } from "../components/drive/DriveModals";
import { UserAvatar } from "../components/drive/UserAvatar";
import { useToast } from "../contexts/ToastContext";

const LazyOfficeDocPreview = lazy(
  () => import("../components/drive/OfficeDocPreview"),
);

function sanitizeZipFilename(name: string): string {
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

function triggerDownload(url: string, filename: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function readErrorDetail(err: unknown, fallback: string): Promise<string> {
  if (axios.isAxiosError(err)) {
    let data: unknown = err.response?.data;
    if (data instanceof Blob) {
      try {
        data = JSON.parse(await data.text());
      } catch {
        return fallback;
      }
    }
    if (data && typeof data === "object") {
      const detail = (data as { detail?: string }).detail;
      if (typeof detail === "string" && detail.trim()) return detail;
    }
  }
  return fallback;
}

const SharedWithMeDetail = () => {
  const { shareId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeFolderId = searchParams.get("folder") || undefined;

  const { success, error: showError } = useToast();
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [detailState, setDetailState] = useState<{
    key: string;
    data: SharedWithMeItemDetailResponse | null;
    error: string | null;
  }>({ key: "", data: null, error: null });

  const [singlePreviewState, setSinglePreviewState] = useState<{
    key: string;
    url: string | null;
    error: string | null;
  }>({ key: "", url: null, error: null });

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
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null);
  const [downloadingZipId, setDownloadingZipId] = useState<string | null>(null);
  const [modalFile, setModalFile] = useState<PublicSharedFile | null>(null);
  const [modalPreviewUrl, setModalPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const requestKey = `${shareId}:${activeFolderId ?? ""}:${debouncedQuery}`;
  const loading = Boolean(shareId) && detailState.key !== requestKey;
  const data = detailState.key === requestKey ? detailState.data : null;
  const fatalError = !shareId
    ? "Invalid share link."
    : detailState.key === requestKey
      ? detailState.error
      : null;

  useEffect(() => {
    if (!shareId) return;
    let cancelled = false;

    getSharedWithMeItemDetail(shareId, {
      folderId: activeFolderId,
      q: debouncedQuery || undefined,
    })
      .then((res) => {
        if (cancelled) return;
        setDetailState({ key: requestKey, data: res, error: null });
      })
      .catch(async (err) => {
        if (cancelled) return;
        const msg = await readErrorDetail(
          err,
          "This shared item is unavailable, expired, or your access has been revoked.",
        );
        if (cancelled) return;
        if (axios.isAxiosError(err) && err.response?.status === 404 && activeFolderId) {
          setSearchParams({}, { replace: true });
          showError("That subfolder is no longer available.");
          return;
        }
        setDetailState({ key: requestKey, data: null, error: msg });
      });

    return () => {
      cancelled = true;
    };
  }, [shareId, activeFolderId, debouncedQuery, requestKey, setSearchParams, showError]);

  const singleFile =
    data?.item_type === "file" ? (data.file ?? null) : null;
  const singlePreviewable = singleFile
    ? canPreviewFile(singleFile.name, singleFile.mime_type)
    : false;
  const previewKey = singleFile ? `${shareId}:${singleFile.id}` : "";
  const previewLoaded = singlePreviewState.key === previewKey;
  const singlePreviewUrl =
    singlePreviewable && previewLoaded ? singlePreviewState.url : null;
  const singlePreviewError =
    singlePreviewable && previewLoaded ? singlePreviewState.error : null;
  const singlePreviewLoading =
    Boolean(singleFile) && singlePreviewable && !previewLoaded;

  useEffect(() => {
    if (!shareId || !singleFile || !singlePreviewable) return;
    let cancelled = false;

    const requestInline = isSafeInlineNativeMime(singleFile.mime_type);
    getSharedWithMePreviewUrl(shareId, { inline: requestInline })
      .then((res) => {
        if (cancelled) return;
        setSinglePreviewState({ key: previewKey, url: res.url, error: null });
      })
      .catch(async (err) => {
        if (cancelled) return;
        const msg = await readErrorDetail(err, "Could not load file preview.");
        if (cancelled) return;
        setSinglePreviewState({ key: previewKey, url: null, error: msg });
      });

    return () => {
      cancelled = true;
    };
  }, [shareId, singleFile, singlePreviewable, previewKey]);

  const share = data?.share;
  const allowDownload = Boolean(share?.allow_download);

  const handleDownloadFile = async (file: PublicSharedFile) => {
    if (!shareId || !allowDownload) return;
    setDownloadingFileId(file.id);
    try {
      const res = await getSharedWithMeDownloadUrl(shareId, {
        fileId: data?.item_type === "folder" ? file.id : undefined,
      });
      triggerDownload(res.url, res.filename);
    } catch (err) {
      showError(await readErrorDetail(err, "Could not download file."));
    } finally {
      setDownloadingFileId(null);
    }
  };

  const handleDownloadFolderZip = async (folder: PublicSharedFolder) => {
    if (!shareId || !allowDownload) return;
    setDownloadingZipId(folder.id);
    const isRoot = data?.root_folder?.id === folder.id;
    const safeName = sanitizeZipFilename(folder.name);
    try {
      const blob = await downloadSharedWithMeFolderZip(shareId, {
        folderId: isRoot ? undefined : folder.id,
      });
      const blobUrl = URL.createObjectURL(blob);
      triggerDownload(blobUrl, `${safeName}.zip`);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      success(`Downloaded "${safeName}.zip"`);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 413) {
        try {
          const created = await startSharedWithMeZipExport(shareId, {
            folderId: isRoot ? undefined : folder.id,
          });
          success("Preparing large folder ZIP in background…");
          for (let attempt = 0; attempt < 150; attempt += 1) {
            await new Promise((r) => setTimeout(r, 2000));
            const statusRes = await getSharedWithMeZipExportStatus(
              shareId,
              created.job_id,
            );
            if (statusRes.status === "ready" && statusRes.download_url) {
              triggerDownload(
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
          showError(
            await readErrorDetail(
              asyncErr,
              "Could not start background ZIP export.",
            ),
          );
          return;
        }
      }
      showError(
        await readErrorDetail(err, "Could not prepare folder ZIP download."),
      );
    } finally {
      setDownloadingZipId(null);
    }
  };

  const handleOpenFolderFile = async (file: PublicSharedFile) => {
    if (!shareId || !data) return;
    if (!canPreviewFile(file.name, file.mime_type)) {
      if (allowDownload) {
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
      const res = await getSharedWithMePreviewUrl(shareId, {
        fileId: file.id,
        inline: requestInline,
      });
      setModalPreviewUrl(res.url);
    } catch (err) {
      setModalFile(null);
      showError(await readErrorDetail(err, "Could not load file preview."));
    }
  };

  const navigateToFolder = (folderId: string) => {
    setSearchInput("");
    setDebouncedQuery("");
    if (data?.root_folder?.id === folderId) {
      setSearchParams({});
    } else {
      setSearchParams({ folder: folderId });
    }
  };

  const activeExtra =
    extraPagination.key === requestKey ? extraPagination : null;
  const currentFoldersMeta =
    activeExtra?.foldersMeta ?? data?.pagination?.folders ?? null;
  const currentFilesMeta =
    activeExtra?.filesMeta ?? data?.pagination?.files ?? null;

  const handleLoadMoreFolders = async () => {
    const cursor = currentFoldersMeta?.next_cursor;
    if (!shareId || !cursor || loadingMoreFolders) return;
    setLoadingMoreFolders(true);
    try {
      const res = await getSharedWithMeItemDetail(shareId, {
        folderId: activeFolderId,
        q: debouncedQuery || undefined,
        target: "folders",
        foldersCursor: cursor,
      });
      const incoming = res.folders ?? [];
      const nextMeta = res.pagination?.folders ?? null;
      setExtraPagination((prev) => {
        const same = prev.key === requestKey;
        return {
          key: requestKey,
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
      showError(await readErrorDetail(err, "Failed to load more folders."));
    } finally {
      setLoadingMoreFolders(false);
    }
  };

  const handleLoadMoreFiles = async () => {
    const cursor = currentFilesMeta?.next_cursor;
    if (!shareId || !cursor || loadingMoreFiles) return;
    setLoadingMoreFiles(true);
    try {
      const res = await getSharedWithMeItemDetail(shareId, {
        folderId: activeFolderId,
        q: debouncedQuery || undefined,
        target: "files",
        filesCursor: cursor,
      });
      const incoming = res.files ?? [];
      const nextMeta = res.pagination?.files ?? null;
      setExtraPagination((prev) => {
        const same = prev.key === requestKey;
        return {
          key: requestKey,
          extraFolders: same ? prev.extraFolders : [],
          foldersMeta: same ? prev.foldersMeta : null,
          extraFiles: mergeUniqueById(same ? prev.extraFiles : [], incoming),
          filesMeta: nextMeta,
        };
      });
    } catch (err) {
      showError(await readErrorDetail(err, "Failed to load more files."));
    } finally {
      setLoadingMoreFiles(false);
    }
  };

  const singlePreviewKind = singleFile
    ? getFilePreviewKind(singleFile.name, singleFile.mime_type)
    : null;
  const resolvedSinglePdfUrl =
    singlePreviewUrl && !allowDownload && !singlePreviewUrl.includes("#")
      ? `${singlePreviewUrl}#toolbar=0&navpanes=0`
      : singlePreviewUrl;

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      <div className="mb-4">
        <Link
          to="/sharedwithme"
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-semibold text-ink-muted transition hover:bg-surface hover:text-ink"
        >
          <ArrowLeft className="size-3.5" />
          Back to Shared with me
        </Link>
      </div>

      {loading ? (
        <div className="flex h-64 flex-col items-center justify-center gap-3 text-ink-muted">
          <Loader2 className="size-7 animate-spin text-accent" />
          <p className="text-sm">Loading shared item…</p>
        </div>
      ) : fatalError || !data || !share ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-line bg-raised px-6 py-16 text-center">
          <span className="grid size-14 place-items-center rounded-2xl bg-red-500/10 text-red-500">
            <AlertTriangle className="size-7" />
          </span>
          <h1 className="mt-4 text-xl font-bold text-ink">
            Shared item unavailable
          </h1>
          <p className="mt-2 max-w-md text-sm text-ink-muted">
            {fatalError ||
              "This share may have expired, been revoked, or the original item may have been removed."}
          </p>
          <Link
            to="/sharedwithme"
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-2.5 text-sm font-semibold text-white shadow-md hover:brightness-110"
          >
            Return to Shared with me
          </Link>
        </div>
      ) : data.item_type === "file" && singleFile ? (
        (() => {
          const { Icon, color } = getFileTypeVisual(
            singleFile.name,
            singleFile.mime_type,
          );
          return (
            <div className="space-y-5">
              <div className="flex flex-col gap-4 rounded-2xl border border-line bg-raised p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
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
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                      <span className="inline-flex items-center gap-1.5">
                        <UserAvatar
                          name={share.owner.full_name}
                          username={share.owner.username}
                          avatarUrl={share.owner.profile_picture}
                          sizeClass="size-5"
                          iconSizeClass="size-3"
                        />
                        Shared by{" "}
                        <span className="font-semibold text-ink">
                          @{share.owner.username}
                        </span>{" "}
                        on {formatShortDate(share.created_at)}
                      </span>
                      <span>· {getFileSize(singleFile.size)}</span>
                      {share.expires_at && (
                        <span className="inline-flex items-center gap-1">
                          · <Clock className="size-3" /> Expires{" "}
                          {formatShortDate(share.expires_at)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {allowDownload ? (
                    <button
                      type="button"
                      onClick={() => void handleDownloadFile(singleFile)}
                      disabled={downloadingFileId === singleFile.id}
                      className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2.5 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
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

              <div
                className={`flex min-h-[55vh] items-center justify-center overflow-auto rounded-2xl border border-line bg-raised ${
                  singlePreviewKind === "office" ? "p-0" : "p-4 sm:p-6"
                }`}
              >
                {!singlePreviewable ? (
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
                        : "Downloads are disabled for this share."}
                    </p>
                  </div>
                ) : singlePreviewLoading ? (
                  <div className="flex flex-col items-center gap-2 text-ink-muted">
                    <Loader2 className="size-7 animate-spin text-accent" />
                    <span className="text-sm">Loading preview…</span>
                  </div>
                ) : singlePreviewError || !singlePreviewUrl ? (
                  <div className="flex max-w-md flex-col items-center gap-2 text-center">
                    <AlertTriangle className="size-6 text-amber-500" />
                    <p className="text-sm font-semibold text-ink">
                      {singlePreviewError || "Could not load preview."}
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
                    className="max-h-[68vh] w-auto rounded-xl object-contain"
                  />
                ) : singlePreviewKind === "video" ? (
                  <video
                    src={singlePreviewUrl}
                    controls
                    controlsList={!allowDownload ? "nodownload" : undefined}
                    onContextMenu={
                      !allowDownload ? (e) => e.preventDefault() : undefined
                    }
                    className="max-h-[68vh] w-full rounded-xl"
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
                    className="h-[68vh] w-full rounded-xl border-0"
                  />
                ) : singlePreviewKind === "office" ? (
                  <Suspense
                    fallback={
                      <div className="flex h-[68vh] w-full flex-col items-center justify-center gap-2 text-ink-muted">
                        <Loader2 className="size-6 animate-spin text-accent" />
                        <span className="text-xs">Loading document viewer…</span>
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
          const currentFolder = data.folder;
          const breadcrumbs = data.breadcrumbs ?? [];
          const folders = mergeUniqueById(
            data.folders ?? [],
            activeExtra?.extraFolders ?? [],
          );
          const files = mergeUniqueById(
            data.files ?? [],
            activeExtra?.extraFiles ?? [],
          );
          const foldersHasMore = Boolean(currentFoldersMeta?.has_more);
          const filesHasMore = Boolean(currentFilesMeta?.has_more);
          const isZippingRoot =
            Boolean(currentFolder) && downloadingZipId === currentFolder?.id;

          return (
            <div className="space-y-5">
              {/* Folder header */}
              <div className="flex flex-col gap-4 rounded-2xl border border-line bg-raised p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
                <div className="min-w-0">
                  <nav
                    aria-label="Breadcrumb"
                    className="flex flex-wrap items-center gap-1.5 text-sm"
                  >
                    <Link
                      to="/sharedwithme"
                      className="rounded-lg px-2 py-1 font-medium text-ink-muted transition hover:bg-surface hover:text-ink"
                    >
                      Shared with me
                    </Link>
                    {breadcrumbs.map((crumb, idx) => {
                      const isLast = idx === breadcrumbs.length - 1;
                      return (
                        <span key={crumb.id} className="flex items-center gap-1.5">
                          <ChevronRight className="size-4 shrink-0 text-ink-muted" />
                          {isLast ? (
                            <span className="inline-flex items-center gap-2 text-lg font-bold text-ink">
                              <Folder className="size-5 fill-accent/20 text-accent" />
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

                  <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <UserAvatar
                        name={share.owner.full_name}
                        username={share.owner.username}
                        avatarUrl={share.owner.profile_picture}
                        sizeClass="size-5"
                        iconSizeClass="size-3"
                      />
                      Shared by{" "}
                      <span className="font-semibold text-ink">
                        @{share.owner.username}
                      </span>{" "}
                      on {formatShortDate(share.created_at)}
                    </span>
                    {share.expires_at && (
                      <span className="inline-flex items-center gap-1">
                        · <Clock className="size-3" /> Expires{" "}
                        {formatShortDate(share.expires_at)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {allowDownload && currentFolder ? (
                    <button
                      type="button"
                      onClick={() => void handleDownloadFolderZip(currentFolder)}
                      disabled={isZippingRoot}
                      className="inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-sm font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60"
                    >
                      {isZippingRoot ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <FolderArchive className="size-4" />
                      )}
                      {isZippingRoot ? "Preparing ZIP…" : "Download ZIP"}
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

              {/* Filter inside folder */}
              <div className="relative w-full max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Filter items in this folder"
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

              {folders.length === 0 && files.length === 0 ? (
                <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
                  <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
                    <Folder className="size-8" />
                  </span>
                  <h2 className="mt-4 text-lg font-semibold text-ink">
                    {debouncedQuery ? "No matching items" : "This folder is empty"}
                  </h2>
                  <p className="mt-1 text-sm text-ink-muted">
                    {debouncedQuery
                      ? "Try a different keyword."
                      : "There are no files or subfolders here."}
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
                            <div className="flex items-center justify-end">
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
                </div>
              ) : (
                <div className="space-y-6">
                  {folders.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                        Folders ({folders.length}
                        {foldersHasMore ? "+" : ""})
                      </h2>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
                        {folders.map((folder) => {
                          const busyZip = downloadingZipId === folder.id;
                          return (
                            <div
                              key={folder.id}
                              className="flex items-center justify-between gap-2 rounded-2xl border border-line bg-raised p-3.5 transition hover:border-accent/40 hover:bg-surface"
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
                    </section>
                  )}

                  {files.length > 0 && (
                    <section className="space-y-3">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                        Files ({files.length}
                        {filesHasMore ? "+" : ""})
                      </h2>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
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
                                    {getFileSize(file.size)} ·{" "}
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
                                    className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs font-medium text-ink transition hover:border-accent/40 hover:text-accent"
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
                                    className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-white transition hover:brightness-110 disabled:opacity-50"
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
                    </section>
                  )}
                </div>
              )}

              {(foldersHasMore || filesHasMore) && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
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
          );
        })()
      )}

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

export default SharedWithMeDetail;
