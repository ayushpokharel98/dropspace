export interface DriveFolder {
  id: string;
  name: string;
  parent_id: string | null;
  is_root: boolean;
  is_starred: boolean;
  is_trashed: boolean;
  trashed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DriveFile {
  id: string;
  name: string;
  original_name: string;
  folder_id: string;
  folder_name: string;
  mime_type: string;
  size: number;
  is_starred: boolean;
  is_trashed: boolean;
  trashed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface BreadcrumbItem {
  id: string;
  name: string;
  is_root: boolean;
}

export interface StorageUsage {
  used_bytes: number;
  pending_bytes: number;
  quota_bytes: number;
  available_bytes: number;
}

export interface CursorPaginationMeta {
  next_cursor: string | null;
  has_more: boolean;
  page_size: number;
}

export interface DualCursorPaginationMeta {
  folders: CursorPaginationMeta;
  files: CursorPaginationMeta;
}

export interface DualPaginationParams {
  folders_cursor?: string;
  files_cursor?: string;
  page_size?: number;
  target?: "folders" | "files";
}

export interface OwnerShareLinksSummary {
  all: number;
  active: number;
  expired: number;
  revoked: number;
  trashed: number;
  password_protected: number;
}

export interface FolderContentsResponse {
  folder: DriveFolder;
  breadcrumbs: BreadcrumbItem[];
  folders: DriveFolder[];
  files: DriveFile[];
  storage: StorageUsage;
  pagination: DualCursorPaginationMeta;
}

export interface FolderTreeResponse {
  folders: DriveFolder[];
  pagination: CursorPaginationMeta;
}

export interface TrashContentsResponse {
  folders: DriveFolder[];
  files: DriveFile[];
  retention_days: number;
  storage: StorageUsage;
  pagination: DualCursorPaginationMeta;
}

export interface StarredContentsResponse {
  folders: DriveFolder[];
  files: DriveFile[];
  pagination: DualCursorPaginationMeta;
}

export interface RecentsResponse {
  files: DriveFile[];
}

export interface SearchDriveResponse {
  folders: DriveFolder[];
  files: DriveFile[];
}

export interface DownloadUrlResponse {
  url: string;
  filename: string;
  mime_type: string;
  inline: boolean;
  expires_in: number;
}

export interface InitiateUploadResponse {
  file_id: string;
  folder_id: string;
  filename: string;
  mime_type: string;
  mode: "single" | "multipart";
  upload_url?: string;
  upload_id?: string;
  part_size: number | null;
  total_parts: number;
}

export interface UploadedPartInfo {
  PartNumber: number;
  ETag: string;
  Size?: number;
}

export interface UploadPartsStatusResponse {
  file_id: string;
  folder_id?: string;
  filename?: string;
  size?: number;
  status: "uploading" | "completed" | "aborted";
  mode: "single" | "multipart";
  part_size: number | null;
  total_parts: number;
  uploaded_parts: UploadedPartInfo[];
}

export type UploadTaskStatus =
  | "queued"
  | "uploading"
  | "offline"
  | "completing"
  | "done"
  | "error"
  | "canceled";

export interface UploadTask {
  id: string;
  file: File;
  fileId?: string;
  folderId: string;
  folderName: string;
  filename: string;
  mode?: "single" | "multipart";
  status: UploadTaskStatus;
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  resumedFromParts: number;
  totalParts: number;
  completedPartsCount: number;
  error?: string;
}

export type ShareMode = "public" | "user";

export interface SharePublicPayload {
  mode: "public";
  folder_id?: string | null;
  file_id?: string | null;
  password?: string | null;
  expires_in?: number | null;
  allow_download?: boolean;
}

export type ShareItemPayload = SharePublicPayload;

export interface PublicShareLink {
  id: string;
  shared_by: string;
  shared_by_profile_picture: string | null;
  shared_folder: string | null;
  shared_file: string | null;
  item_type: "folder" | "file";
  is_active: boolean;
  is_password_protected: boolean;
  allow_download: boolean;
  expires_at: string | null;
  created_at: string;
}

export interface PublicSharedFolder {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicSharedFile {
  id: string;
  name: string;
  original_name: string;
  folder_id: string;
  mime_type: string;
  size: number;
  created_at: string;
  updated_at: string;
}

export interface PublicShareDetailResponse {
  link: PublicShareLink;
  item_type: "folder" | "file";
  requires_password: boolean;
  unlocked: boolean;
  file?: PublicSharedFile;
  root_folder?: PublicSharedFolder;
  folder?: PublicSharedFolder;
  breadcrumbs?: BreadcrumbItem[];
  folders?: PublicSharedFolder[];
  files?: PublicSharedFile[];
  pagination?: DualCursorPaginationMeta;
}

export interface PublicShareVerifyResponse extends PublicShareDetailResponse {
  unlock_token: string;
}

export type ShareLinkStatus = "active" | "expired" | "revoked" | "trashed";

export interface OwnerShareLink {
  id: string;
  token: string | null;
  shared_by: string;
  shared_by_profile_picture: string | null;
  shared_folder: string | null;
  shared_file: string | null;
  item_type?: "folder" | "file";
  item_name?: string | null;
  item_mime_type?: string | null;
  item_size?: number | null;
  item_is_trashed?: boolean;
  status?: ShareLinkStatus;
  is_active: boolean;
  is_password_protected: boolean;
  allow_download: boolean;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface OwnerShareLinksResponse {
  links: OwnerShareLink[];
  pagination: CursorPaginationMeta;
  summary?: OwnerShareLinksSummary;
}

export interface ShareItemResponse {
  detail: string;
  token: string;
  share_url?: string;
  link?: OwnerShareLink;
}

// ------------------------------------------------------------------
// User-to-User Sharing Types
// ------------------------------------------------------------------

export type UserSharePermission = "view" | "download";

export type UserShareStatus = "active" | "expired" | "revoked" | "trashed";

export interface ShareUserSummary {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  full_name: string;
  profile_picture: string | null;
}

export interface ShareUserSearchResult extends ShareUserSummary {
  has_active_share: boolean;
}

export interface ShareUserSearchResponse {
  users: ShareUserSearchResult[];
  pagination: CursorPaginationMeta;
}

export interface OwnerUserShare {
  id: string;
  owner: ShareUserSummary;
  recipient: ShareUserSummary;
  shared_folder: string | null;
  shared_file: string | null;
  item_type: "folder" | "file";
  item_name: string | null;
  item_mime_type: string | null;
  item_size: number | null;
  item_is_trashed: boolean;
  permission: UserSharePermission;
  allow_download: boolean;
  status: UserShareStatus;
  is_active: boolean;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RecipientUserShare {
  id: string;
  owner: ShareUserSummary;
  shared_folder: string | null;
  shared_file: string | null;
  item_type: "folder" | "file";
  item_name: string | null;
  item_mime_type: string | null;
  item_size: number | null;
  item_updated_at: string | null;
  permission: UserSharePermission;
  allow_download: boolean;
  expires_at: string | null;
  created_at: string;
}

export interface OwnerUserSharesSummary {
  all: number;
  active: number;
  expired: number;
  revoked: number;
  trashed: number;
}

export interface OwnerUserSharesResponse {
  shares: OwnerUserShare[];
  pagination: CursorPaginationMeta;
  summary?: OwnerUserSharesSummary;
}

export interface RecipientUserSharesResponse {
  shares: RecipientUserShare[];
  pagination: CursorPaginationMeta;
}

export interface CreateUserSharesPayload {
  folder_id?: string | null;
  file_id?: string | null;
  recipient_ids: number[];
  permission: UserSharePermission;
  expires_in?: number | null;
}

export interface CreateUserSharesResponse {
  detail: string;
  shares: OwnerUserShare[];
}

export interface SharedWithMeItemDetailResponse {
  share: RecipientUserShare;
  item_type: "folder" | "file";
  file?: PublicSharedFile;
  root_folder?: PublicSharedFolder;
  folder?: PublicSharedFolder;
  breadcrumbs?: BreadcrumbItem[];
  folders?: PublicSharedFolder[];
  files?: PublicSharedFile[];
  pagination?: DualCursorPaginationMeta;
}
