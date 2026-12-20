import { apiFetch } from "./api";
import type {
  DownloadUrlResponse,
  DriveFile,
  DriveFolder,
  FolderContentsResponse,
  InitiateUploadResponse,
  RecentsResponse,
  SearchDriveResponse,
  ShareItemPayload,
  ShareItemResponse,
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
): Promise<FolderContentsResponse> {
  if (!folderId || folderId === "root") {
    return apiFetch<FolderContentsResponse>("/drive/folders/root/");
  }
  return apiFetch<FolderContentsResponse>(`/drive/folders/${folderId}/contents/`);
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
  excludeFolderId?: string,
): Promise<{ folders: DriveFolder[] }> {
  const params = excludeFolderId ? { exclude_folder_id: excludeFolderId } : undefined;
  return apiFetch<{ folders: DriveFolder[] }>("/drive/folders/tree/", {
    params,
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

export async function getStarredItems(): Promise<StarredContentsResponse> {
  return apiFetch<StarredContentsResponse>("/drive/starred/");
}

export async function getRecentFiles(): Promise<RecentsResponse> {
  return apiFetch<RecentsResponse>("/drive/recent/");
}

export async function searchDrive(query: string): Promise<SearchDriveResponse> {
  return apiFetch<SearchDriveResponse>("/drive/search/", {
    params: { q: query },
  });
}

export async function getTrashItems(): Promise<TrashContentsResponse> {
  return apiFetch<TrashContentsResponse>("/drive/trash/");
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

// ------------------------------------------------------------------
// Share Test API (frontend stub)
// ------------------------------------------------------------------

export async function shareDriveItem(
  payload: ShareItemPayload,
): Promise<ShareItemResponse> {
  const randomValue =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);

  console.log("Share test API random value:", randomValue, payload);

  await new Promise((resolve) => setTimeout(resolve, 200));

  if (payload.mode === "public") {
    return {
      detail: "Link created successfully.",
      token: randomValue,
      share_url: `${window.location.origin}/shared/${randomValue}`,
    };
  }

  return {
    detail: `Shared with ${payload.recipient}.`,
    token: randomValue,
  };
}
