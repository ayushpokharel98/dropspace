import { apiFetch, publicApiFetch } from "./api";
import type {
  DownloadUrlResponse,
  DriveFile,
  DriveFolder,
  DualPaginationParams,
  FolderContentsResponse,
  FolderTreeResponse,
  InitiateUploadResponse,
  OwnerShareLink,
  OwnerShareLinksResponse,
  PublicShareDetailResponse,
  PublicShareVerifyResponse,
  RecentsResponse,
  SearchDriveResponse,
  ShareItemPayload,
  ShareItemResponse,
  ShareLinkStatus,
  StarredContentsResponse,
  StorageUsage,
  TrashContentsResponse,
  UploadedPartInfo,
  UploadPartsStatusResponse,
} from "../types/Drive";

export async function getStorageQuota(): Promise<StorageUsage> {
  return apiFetch<StorageUsage>("/drive/quota/");
}

export async function getFolderContents(
  folderId: string = "root",
  params?: DualPaginationParams,
): Promise<FolderContentsResponse> {
  const endpoint =
    !folderId || folderId === "root"
      ? "/drive/folders/root/"
      : `/drive/folders/${folderId}/contents/`;
  return apiFetch<FolderContentsResponse>(endpoint, {
    params,
  });
}

export async function createFolder(payload: {
  name: string;
  parent_id?: string;
}): Promise<DriveFolder> {
  return apiFetch<DriveFolder>("/drive/folders/", {
    method: "POST",
    data: payload,
  });
}

export async function getFolderTree(
  options?:
    | string
    | { excludeFolderId?: string; cursor?: string; pageSize?: number },
): Promise<FolderTreeResponse> {
  const opts =
    typeof options === "string" ? { excludeFolderId: options } : options;
  const params: Record<string, string | number> = {};
  if (opts?.excludeFolderId) params.exclude_folder_id = opts.excludeFolderId;
  if (opts?.cursor) params.cursor = opts.cursor;
  if (opts?.pageSize) params.page_size = opts.pageSize;

  return apiFetch<FolderTreeResponse>("/drive/folders/tree/", {
    params: Object.keys(params).length > 0 ? params : undefined,
  });
}

export async function updateFolder(
  folderId: string,
  payload: { name?: string; parent_id?: string; is_starred?: boolean },
): Promise<DriveFolder> {
  return apiFetch<DriveFolder>(`/drive/folders/${folderId}/`, {
    method: "PATCH",
    data: payload,
  });
}

export async function trashFolder(folderId: string): Promise<DriveFolder> {
  return apiFetch<DriveFolder>(`/drive/folders/${folderId}/trash/`, {
    method: "POST",
  });
}

export async function restoreFolder(folderId: string): Promise<DriveFolder> {
  return apiFetch<DriveFolder>(`/drive/folders/${folderId}/restore/`, {
    method: "POST",
  });
}

export async function deleteFolderPermanently(
  folderId: string,
): Promise<{ detail: string; deleted_files: number; storage: StorageUsage }> {
  return apiFetch(`/drive/folders/${folderId}/`, {
    method: "DELETE",
  });
}

export async function updateFile(
  fileId: string,
  payload: { name?: string; folder_id?: string; is_starred?: boolean },
): Promise<DriveFile> {
  return apiFetch<DriveFile>(`/drive/files/${fileId}/`, {
    method: "PATCH",
    data: payload,
  });
}

export async function trashFile(fileId: string): Promise<DriveFile> {
  return apiFetch<DriveFile>(`/drive/files/${fileId}/trash/`, {
    method: "POST",
  });
}

export async function restoreFile(fileId: string): Promise<DriveFile> {
  return apiFetch<DriveFile>(`/drive/files/${fileId}/restore/`, {
    method: "POST",
  });
}

export async function deleteFilePermanently(
  fileId: string,
): Promise<{ detail: string; storage: StorageUsage }> {
  return apiFetch(`/drive/files/${fileId}/`, {
    method: "DELETE",
  });
}

export async function getFileDownloadUrl(
  fileId: string,
  inline = false,
): Promise<DownloadUrlResponse> {
  return apiFetch<DownloadUrlResponse>(`/drive/files/${fileId}/download/`, {
    params: inline ? { inline: "1" } : undefined,
  });
}

export async function getStarredItems(
  params?: DualPaginationParams,
): Promise<StarredContentsResponse> {
  return apiFetch<StarredContentsResponse>("/drive/starred/", { params });
}

export async function getRecentFiles(): Promise<RecentsResponse> {
  return apiFetch<RecentsResponse>("/drive/recent/");
}

export async function searchDrive(query: string): Promise<SearchDriveResponse> {
  return apiFetch<SearchDriveResponse>("/drive/search/", {
    params: { q: query },
  });
}

export async function getTrashItems(
  params?: DualPaginationParams,
): Promise<TrashContentsResponse> {
  return apiFetch<TrashContentsResponse>("/drive/trash/", { params });
}

export async function emptyTrash(): Promise<{
  detail: string;
  purged_files: number;
  storage: StorageUsage;
}> {
  return apiFetch("/drive/trash/", {
    method: "DELETE",
  });
}

// ------------------------------------------------------------------
// Upload Control Plane APIs
// ------------------------------------------------------------------

export async function initiateUpload(payload: {
  folder_id: string;
  filename: string;
  size: number;
  mime_type: string;
}): Promise<InitiateUploadResponse> {
  return apiFetch<InitiateUploadResponse>("/drive/uploads/initiate/", {
    method: "POST",
    data: payload,
  });
}

export async function getPartUploadUrls(
  fileId: string,
  partNumbers: number[],
): Promise<{ file_id: string; urls: Record<string, string> }> {
  return apiFetch<{ file_id: string; urls: Record<string, string> }>(
    `/drive/uploads/${fileId}/part-url/`,
    {
      method: "POST",
      data: { part_numbers: partNumbers },
    },
  );
}

export async function getUploadPartsStatus(
  fileId: string,
): Promise<UploadPartsStatusResponse> {
  return apiFetch<UploadPartsStatusResponse>(`/drive/uploads/${fileId}/parts/`);
}

export async function completeUpload(
  fileId: string,
  parts?: UploadedPartInfo[],
): Promise<{ file: DriveFile; storage: StorageUsage }> {
  return apiFetch<{ file: DriveFile; storage: StorageUsage }>(
    `/drive/uploads/${fileId}/complete/`,
    {
      method: "POST",
      data: parts ? { parts } : {},
    },
  );
}

export async function abortUpload(
  fileId: string,
): Promise<{ detail: string; storage: StorageUsage }> {
  return apiFetch<{ detail: string; storage: StorageUsage }>(
    `/drive/uploads/${fileId}/abort/`,
    {
      method: "POST",
    },
  );
}

export async function getOwnerShareLinks(
  params: {
    folder_id?: string;
    file_id?: string;
    include_inactive?: boolean;
    status?: ShareLinkStatus | "all";
    q?: string;
    cursor?: string;
    page_size?: number;
  } = {},
): Promise<OwnerShareLinksResponse> {
  const query: Record<string, string | number> = {};
  if (params.folder_id) query.folder_id = params.folder_id;
  if (params.file_id) query.file_id = params.file_id;
  if (params.include_inactive) query.include_inactive = "1";
  if (params.status && params.status !== "all") query.status = params.status;
  if (params.q && params.q.trim()) query.q = params.q.trim();
  if (params.cursor) query.cursor = params.cursor;
  if (params.page_size) query.page_size = params.page_size;

  return apiFetch<OwnerShareLinksResponse>("/drive/share/public/", {
    params: Object.keys(query).length > 0 ? query : undefined,
  });
}

export async function updateOwnerShareLink(
  linkId: string,
  payload: {
    allow_download?: boolean;
    password?: string | null;
    expires_in?: number | null;
  },
): Promise<{ detail: string; link: OwnerShareLink }> {
  return apiFetch<{ detail: string; link: OwnerShareLink }>(
    `/drive/share/links/${linkId}/`,
    {
      method: "PATCH",
      data: payload,
    },
  );
}

export async function revokeOwnerShareLink(
  linkId: string,
): Promise<{ detail: string; link: OwnerShareLink }> {
  return apiFetch<{ detail: string; link: OwnerShareLink }>(
    `/drive/share/links/${linkId}/revoke/`,
    {
      method: "POST",
    },
  );
}

export async function deleteOwnerShareLink(
  linkId: string,
): Promise<{ detail: string }> {
  return apiFetch<{ detail: string }>(`/drive/share/links/${linkId}/`, {
    method: "DELETE",
  });
}

export async function shareDriveItem(
  payload: ShareItemPayload,
): Promise<ShareItemResponse> {
  const response = await apiFetch<{
    detail: string;
    token: string;
    link?: OwnerShareLink;
  }>("/drive/share/public/", {
    method: "POST",
    data: payload,
  });

  const rawToken = response.link?.token ?? response.token;

  if (payload.mode === "public") {
    return {
      detail: response.detail || "Link created successfully.",
      token: rawToken,
      share_url: `${window.location.origin}/shared/${rawToken}`,
      link: response.link,
    };
  }

  return {
    detail: `Shared with ${payload.recipient}.`,
    token: rawToken,
    link: response.link,
  };
}

// ------------------------------------------------------------------
// Public Share Link APIs (anonymous or signed-in)
// ------------------------------------------------------------------

function buildUnlockHeaders(unlockToken?: string | null): Record<string, string> | undefined {
  return unlockToken ? { "X-Share-Unlock-Token": unlockToken } : undefined;
}

export async function getPublicShareItem(
  token: string,
  options?: {
    folderId?: string;
    unlockToken?: string | null;
    foldersCursor?: string;
    filesCursor?: string;
    pageSize?: number;
    target?: "folders" | "files";
  },
): Promise<PublicShareDetailResponse> {
  const params: Record<string, string | number> = {};
  if (options?.folderId) params.folder_id = options.folderId;
  if (options?.foldersCursor) params.folders_cursor = options.foldersCursor;
  if (options?.filesCursor) params.files_cursor = options.filesCursor;
  if (options?.pageSize) params.page_size = options.pageSize;
  if (options?.target) params.target = options.target;

  return publicApiFetch<PublicShareDetailResponse>(
    `/drive/share/public/${encodeURIComponent(token)}/`,
    {
      params: Object.keys(params).length > 0 ? params : undefined,
      headers: buildUnlockHeaders(options?.unlockToken),
    },
  );
}

export async function verifyPublicSharePassword(
  token: string,
  password: string,
  options?: { folderId?: string },
): Promise<PublicShareVerifyResponse> {
  return publicApiFetch<PublicShareVerifyResponse>(
    `/drive/share/public/${encodeURIComponent(token)}/verify/`,
    {
      method: "POST",
      data: { password },
      params: options?.folderId ? { folder_id: options.folderId } : undefined,
    },
  );
}

export async function getPublicSharePreviewUrl(
  token: string,
  options?: { fileId?: string; inline?: boolean; unlockToken?: string | null },
): Promise<DownloadUrlResponse> {
  const params: Record<string, string> = {};
  if (options?.fileId) params.file_id = options.fileId;
  if (options?.inline !== undefined) params.inline = options.inline ? "1" : "0";

  return publicApiFetch<DownloadUrlResponse>(
    `/drive/share/public/${encodeURIComponent(token)}/preview/`,
    {
      params: Object.keys(params).length > 0 ? params : undefined,
      headers: buildUnlockHeaders(options?.unlockToken),
    },
  );
}

export async function getPublicShareFileDownloadUrl(
  token: string,
  options?: { fileId?: string; unlockToken?: string | null },
): Promise<DownloadUrlResponse> {
  return publicApiFetch<DownloadUrlResponse>(
    `/drive/share/public/${encodeURIComponent(token)}/download/`,
    {
      params: options?.fileId ? { file_id: options.fileId } : undefined,
      headers: buildUnlockHeaders(options?.unlockToken),
    },
  );
}

export async function downloadPublicShareFolderZip(
  token: string,
  options?: { folderId?: string; unlockToken?: string | null },
): Promise<Blob> {
  return publicApiFetch<Blob>(
    `/drive/share/public/${encodeURIComponent(token)}/download/`,
    {
      params: options?.folderId ? { folder_id: options.folderId } : undefined,
      headers: buildUnlockHeaders(options?.unlockToken),
      responseType: "blob",
    },
  );
}
