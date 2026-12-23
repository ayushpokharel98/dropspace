import axios from "axios";
import {
  abortUpload,
  completeUpload,
  getPartUploadUrls,
  getUploadPartsStatus,
  initiateUpload,
} from "./DriveService";
import type {
  DriveFile,
  StorageUsage,
  UploadedPartInfo,
  UploadTaskStatus,
} from "../types/Drive";

// Clean Axios client for direct S3/RustFS presigned PUT calls (no cookies or Bearer header)
const s3Client = axios.create();

const RESUME_STORAGE_PREFIX = "dropspace_mp_v1:";
const RESUME_MAX_AGE_MS = 23 * 60 * 60 * 1000; // 23 hours
const MULTIPART_CONCURRENCY = 3;
const URL_BATCH_SIZE = 15;
const MAX_PART_RETRIES = 5;

interface StoredResumeEntry {
  fileId: string;
  folderId: string;
  filename: string;
  partSize: number;
  totalParts: number;
  savedAt: number;
}

export interface UploadProgressSnapshot {
  fileId?: string;
  filename?: string;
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
}

function buildResumeKey(file: File, folderId: string): string {
  return `${RESUME_STORAGE_PREFIX}${folderId}:${file.name}:${file.size}:${file.lastModified}`;
}

function loadResumeEntry(file: File, folderId: string): StoredResumeEntry | null {
  try {
    const raw = localStorage.getItem(buildResumeKey(file, folderId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredResumeEntry;
    if (Date.now() - parsed.savedAt > RESUME_MAX_AGE_MS) {
      localStorage.removeItem(buildResumeKey(file, folderId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveResumeEntry(file: File, folderId: string, entry: StoredResumeEntry): void {
  try {
    localStorage.setItem(buildResumeKey(file, folderId), JSON.stringify(entry));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearResumeEntry(file: File, folderId: string): void {
  try {
    localStorage.removeItem(buildResumeKey(file, folderId));
  } catch {
    // Ignore
  }
}

export function clearAllResumeEntries(): void {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(RESUME_STORAGE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function isCanceledError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (axios.isCancel(err)) return true;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  return false;
}

function isTransientNetworkError(err: unknown): boolean {
  if (!navigator.onLine) return true;
  if (axios.isAxiosError(err)) {
    if (!err.response) return true;
    const status = err.response.status;
    return status === 408 || status === 429 || status >= 500;
  }
  return false;
}

function waitForOnline(
  signal: AbortSignal | undefined,
  onOfflineWait: () => void,
  onOnlineResume: () => void,
): Promise<void> {
  if (navigator.onLine) return Promise.resolve();
  onOfflineWait();

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    const handleOnline = () => {
      cleanup();
      onOnlineResume();
      resolve();
    };
    const handleAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => {
      window.removeEventListener("online", handleOnline);
      signal?.removeEventListener("abort", handleAbort);
    };

    window.addEventListener("online", handleOnline);
    signal?.addEventListener("abort", handleAbort);
  });
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function executeResumableUpload(options: {
  file: File;
  folderId: string;
  signal: AbortSignal;
  onProgress: (snapshot: UploadProgressSnapshot) => void;
  onFileIdAssigned?: (fileId: string) => void;
}): Promise<{ file: DriveFile; storage: StorageUsage }> {
  const { file, folderId, signal, onProgress, onFileIdAssigned } = options;
  const contentType = file.type || "application/octet-stream";

  // Check if an interrupted multipart session exists in localStorage & RustFS
  let fileId = "";
  let filename = file.name;
  let mode: "single" | "multipart" = "single";
  let singleUploadUrl: string | undefined;
  let partSize = 0;
  let totalParts = 1;
  let existingParts: UploadedPartInfo[] = [];

  const savedSession = loadResumeEntry(file, folderId);
  if (savedSession) {
    try {
      await waitForOnline(
        signal,
        () =>
          onProgress({
            status: "offline",
            percent: 0,
            uploadedBytes: 0,
            totalBytes: file.size,
            speedBps: 0,
            etaSeconds: null,
            resumedFromParts: 0,
            totalParts: savedSession.totalParts,
            completedPartsCount: 0,
          }),
        () => {},
      );

      const remoteStatus = await getUploadPartsStatus(savedSession.fileId);
      if (
        remoteStatus.status === "uploading" &&
        remoteStatus.mode === "multipart" &&
        remoteStatus.part_size
      ) {
        fileId = remoteStatus.file_id;
        filename = remoteStatus.filename || savedSession.filename;
        mode = "multipart";
        partSize = remoteStatus.part_size;
        totalParts = remoteStatus.total_parts;
        existingParts = remoteStatus.uploaded_parts || [];
        onFileIdAssigned?.(fileId);
      } else {
        clearResumeEntry(file, folderId);
      }
    } catch (err) {
      if (isCanceledError(err, signal)) throw err;
      clearResumeEntry(file, folderId);
    }
  }

  // Initiate fresh upload if not resumed
  if (!fileId) {
    await waitForOnline(
      signal,
      () =>
        onProgress({
          status: "offline",
          percent: 0,
          uploadedBytes: 0,
          totalBytes: file.size,
          speedBps: 0,
          etaSeconds: null,
          resumedFromParts: 0,
          totalParts: 1,
          completedPartsCount: 0,
        }),
      () => {},
    );

    const init = await initiateUpload({
      folder_id: folderId,
      filename: file.name,
      size: file.size,
      mime_type: contentType,
    });

    fileId = init.file_id;
    filename = init.filename;
    mode = init.mode;
    singleUploadUrl = init.upload_url;
    partSize = init.part_size ?? file.size;
    totalParts = init.total_parts;
    onFileIdAssigned?.(fileId);

    if (mode === "multipart" && init.part_size) {
      saveResumeEntry(file, folderId, {
        fileId,
        folderId,
        filename,
        partSize: init.part_size,
        totalParts: init.total_parts,
        savedAt: Date.now(),
      });
    }
  }

  // Speed calculation baseline (exclude pre-existing resumed bytes from live speed)
  const resumedBytesInitial = existingParts.reduce(
    (acc, p) => acc + (p.Size ?? 0),
    0,
  );
  const transferStartTime = performance.now();

  // ------------------------------------------------------------------
  // Single PUT Flow (< 10 MiB)
  // ------------------------------------------------------------------
  if (mode === "single") {
    let attempt = 0;
    while (true) {
      try {
        await waitForOnline(
          signal,
          () =>
            onProgress({
              fileId,
              filename,
              mode: "single",
              status: "offline",
              percent: 0,
              uploadedBytes: 0,
              totalBytes: file.size,
              speedBps: 0,
              etaSeconds: null,
              resumedFromParts: 0,
              totalParts: 1,
              completedPartsCount: 0,
            }),
          () => {},
        );

        await s3Client.put(singleUploadUrl!, file, {
          signal,
          headers: { "Content-Type": contentType },
          onUploadProgress: (evt) => {
            const loaded = file.size === 0 ? 0 : Math.min(evt.loaded, file.size);
            const elapsedSec = Math.max(
              (performance.now() - transferStartTime) / 1000,
              0.05,
            );
            const speedBps = loaded / elapsedSec;
            const remaining = Math.max(0, file.size - loaded);
            const etaSeconds = speedBps > 0 ? Math.ceil(remaining / speedBps) : null;
            const percent =
              file.size === 0 ? 100 : Math.min(100, Math.round((loaded / file.size) * 100));

            onProgress({
              fileId,
              filename,
              mode: "single",
              status: "uploading",
              percent,
              uploadedBytes: loaded,
              totalBytes: file.size,
              speedBps,
              etaSeconds,
              resumedFromParts: 0,
              totalParts: 1,
              completedPartsCount: percent === 100 ? 1 : 0,
            });
          },
        });
        break;
      } catch (err) {
        if (isCanceledError(err, signal)) throw err;
        attempt++;
        if (!isTransientNetworkError(err) || attempt >= MAX_PART_RETRIES) {
          throw err;
        }
        const backoff = Math.min(1000 * 2 ** attempt, 12000) + Math.random() * 400;
        await sleepWithAbort(backoff, signal);
      }
    }

    onProgress({
      fileId,
      filename,
      mode: "single",
      status: "completing",
      percent: 100,
      uploadedBytes: file.size,
      totalBytes: file.size,
      speedBps: 0,
      etaSeconds: 0,
      resumedFromParts: 0,
      totalParts: 1,
      completedPartsCount: 1,
    });

    return completeUpload(fileId);
  }

  // ------------------------------------------------------------------
  // Concurrent Resumable Multipart Flow (>= 10 MiB)
  // ------------------------------------------------------------------
  const loadedByPart = new Float64Array(totalParts + 1);
  const completedMap = new Map<number, UploadedPartInfo>();

  for (const part of existingParts) {
    const start = (part.PartNumber - 1) * partSize;
    const expectedChunkSize = Math.min(partSize, file.size - start);
    loadedByPart[part.PartNumber] = part.Size ?? expectedChunkSize;
    completedMap.set(part.PartNumber, {
      PartNumber: part.PartNumber,
      ETag: part.ETag,
    });
  }

  const resumedFromParts = completedMap.size;
  const pendingQueue: number[] = [];
  for (let p = 1; p <= totalParts; p++) {
    if (!completedMap.has(p)) {
      pendingQueue.push(p);
    }
  }

  // Cache of presigned part URLs fetched in batches so we minimize control-plane roundtrips
  const urlCache = new Map<number, string>();
  let urlBatchPromise: Promise<void> | null = null;
  let lastEmitAt = 0;

  const emitMultipartProgress = (status: UploadTaskStatus, force = false) => {
    const now = performance.now();
    if (!force && now - lastEmitAt < 80) return;
    lastEmitAt = now;

    let totalLoaded = 0;
    for (let i = 1; i <= totalParts; i++) {
      totalLoaded += loadedByPart[i];
    }
    totalLoaded = Math.min(totalLoaded, file.size);

    const sessionTransferred = Math.max(0, totalLoaded - resumedBytesInitial);
    const elapsedSec = Math.max((now - transferStartTime) / 1000, 0.05);
    const speedBps = status === "offline" ? 0 : sessionTransferred / elapsedSec;
    const remaining = Math.max(0, file.size - totalLoaded);
    const etaSeconds =
      speedBps > 100 ? Math.ceil(remaining / speedBps) : null;
    const percent =
      file.size === 0
        ? 100
        : Math.min(100, Math.round((totalLoaded / file.size) * 100));

    onProgress({
      fileId,
      filename,
      mode: "multipart",
      status,
      percent,
      uploadedBytes: totalLoaded,
      totalBytes: file.size,
      speedBps,
      etaSeconds,
      resumedFromParts,
      totalParts,
      completedPartsCount: completedMap.size,
    });
  };

  emitMultipartProgress(navigator.onLine ? "uploading" : "offline", true);

  async function ensurePartUrl(partNumber: number, forceRefresh = false): Promise<string> {
    if (!forceRefresh && urlCache.has(partNumber)) {
      return urlCache.get(partNumber)!;
    }

    if (forceRefresh) {
      urlCache.delete(partNumber);
      const singleRes = await getPartUploadUrls(fileId, [partNumber]);
      const freshUrl = singleRes.urls[String(partNumber)];
      urlCache.set(partNumber, freshUrl);
      return freshUrl;
    }

    if (urlBatchPromise) {
      await urlBatchPromise;
      if (urlCache.has(partNumber)) {
        return urlCache.get(partNumber)!;
      }
    }

    urlBatchPromise = (async () => {
      const batchTargets: number[] = [partNumber];
      for (const candidate of pendingQueue) {
        if (batchTargets.length >= URL_BATCH_SIZE) break;
        if (!urlCache.has(candidate) && candidate !== partNumber) {
          batchTargets.push(candidate);
        }
      }
      const res = await getPartUploadUrls(fileId, batchTargets);
      for (const [numStr, signedUrl] of Object.entries(res.urls)) {
        urlCache.set(Number(numStr), signedUrl);
      }
    })().finally(() => {
      urlBatchPromise = null;
    });

    await urlBatchPromise;
    return urlCache.get(partNumber)!;
  }

  let queueIndex = 0;

  async function worker() {
    while (true) {
      if (signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      const idx = queueIndex++;
      if (idx >= pendingQueue.length) return;

      const partNumber = pendingQueue[idx];
      const start = (partNumber - 1) * partSize;
      const end = Math.min(start + partSize, file.size);
      const chunk = file.slice(start, end);

      let attempt = 0;
      while (true) {
        try {
          await waitForOnline(
            signal,
            () => emitMultipartProgress("offline", true),
            () => emitMultipartProgress("uploading", true),
          );

          const signedUrl = await ensurePartUrl(partNumber, attempt > 0);
          const response = await s3Client.put(signedUrl, chunk, {
            signal,
            headers: { "Content-Type": "application/octet-stream" },
            onUploadProgress: (evt) => {
              loadedByPart[partNumber] = Math.min(evt.loaded, chunk.size);
              emitMultipartProgress("uploading");
            },
          });

          const rawEtag =
            (response.headers["etag"] as string | undefined) ||
            (response.headers["ETag"] as string | undefined) ||
            "";

          loadedByPart[partNumber] = chunk.size;
          completedMap.set(partNumber, {
            PartNumber: partNumber,
            ETag: rawEtag,
          });
          emitMultipartProgress("uploading", true);
          break;
        } catch (err) {
          if (isCanceledError(err, signal)) throw err;

          // Reset this part's byte counter so retry doesn't double-count
          loadedByPart[partNumber] = 0;
          emitMultipartProgress(navigator.onLine ? "uploading" : "offline", true);

          if (!navigator.onLine) {
            // Do not burn retry attempts while completely offline; wait for reconnect
            continue;
          }

          attempt++;
          if (!isTransientNetworkError(err) || attempt >= MAX_PART_RETRIES) {
            throw err;
          }
          const backoff = Math.min(1000 * 2 ** attempt, 15000) + Math.random() * 500;
          await sleepWithAbort(backoff, signal);
        }
      }
    }
  }

  if (pendingQueue.length > 0) {
    const workerCount = Math.min(MULTIPART_CONCURRENCY, pendingQueue.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  }

  emitMultipartProgress("completing", true);

  const orderedParts = Array.from(completedMap.values()).sort(
    (a, b) => a.PartNumber - b.PartNumber,
  );
  let completedResult: { file: DriveFile; storage: StorageUsage };
  try {
    completedResult = await completeUpload(fileId, orderedParts);
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 409) {
      await sleepWithAbort(1000, signal);
      completedResult = await completeUpload(fileId, orderedParts);
    } else {
      throw err;
    }
  }
  clearResumeEntry(file, folderId);
  return completedResult;
}

export async function cancelUploadSession(
  fileId: string | undefined,
  file: File,
  folderId: string,
): Promise<void> {
  clearResumeEntry(file, folderId);
  if (fileId) {
    try {
      await abortUpload(fileId);
    } catch {
      // Best-effort abort
    }
  }
}
