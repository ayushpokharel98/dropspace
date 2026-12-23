import { beforeEach, describe, expect, it, vi } from "vitest";

const { putSpy } = vi.hoisted(() => ({ putSpy: vi.fn() }));

vi.mock("axios", async (importOriginal) => {
  const actual = await importOriginal<typeof import("axios")>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: () => ({ put: putSpy }),
      isAxiosError: (err: unknown) =>
        actual.default.isAxiosError(err) ||
        Boolean((err as { isAxiosError?: boolean } | null)?.isAxiosError),
      isCancel: actual.default.isCancel,
    },
  };
});

vi.mock("../../services/DriveService", () => ({
  initiateUpload: vi.fn(),
  getPartUploadUrls: vi.fn(),
  getUploadPartsStatus: vi.fn(),
  completeUpload: vi.fn(),
  abortUpload: vi.fn(),
}));

import * as DriveService from "../../services/DriveService";
import {
  cancelUploadSession,
  clearAllResumeEntries,
  executeResumableUpload,
} from "../../services/uploadManager";

describe("uploadManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("executes a single PUT upload and completes it", async () => {
    const file = new File(["hello world"], "hello.txt", { type: "text/plain" });
    vi.mocked(DriveService.initiateUpload).mockResolvedValue({
      file_id: "f-single-1",
      folder_id: "root",
      filename: "hello.txt",
      mime_type: "text/plain",
      mode: "single",
      upload_url: "https://rustfs.local/put",
      part_size: null,
      total_parts: 1,
    });
    putSpy.mockResolvedValue({ headers: { etag: '"e1"' } });
    vi.mocked(DriveService.completeUpload).mockResolvedValue({
      file: { id: "f-single-1", name: "hello.txt", size: file.size } as never,
      storage: {
        used_bytes: file.size,
        pending_bytes: 0,
        quota_bytes: 1000,
        available_bytes: 1000 - file.size,
      },
    });

    const controller = new AbortController();
    const result = await executeResumableUpload({
      file,
      folderId: "root",
      signal: controller.signal,
      onProgress: vi.fn(),
    });

    expect(DriveService.initiateUpload).toHaveBeenCalledTimes(1);
    expect(putSpy).toHaveBeenCalledWith(
      "https://rustfs.local/put",
      file,
      expect.objectContaining({ headers: { "Content-Type": "text/plain" } }),
    );
    expect(DriveService.completeUpload).toHaveBeenCalledWith("f-single-1");
    expect(result.file.id).toBe("f-single-1");
  });

  it("resumes a multipart upload from already uploaded parts and retries on 409", async () => {
    const partSize = 5 * 1024 * 1024;
    const totalSize = 11 * 1024 * 1024;
    const file = new File([new Uint8Array(totalSize)], "big.bin", {
      type: "application/octet-stream",
    });

    // Seed saved resume session matching file key
    localStorage.setItem(
      `dropspace_mp_v1:root:${file.name}:${file.size}:${file.lastModified}`,
      JSON.stringify({
        fileId: "f-mp-1",
        folderId: "root",
        filename: "big.bin",
        partSize,
        totalParts: 3,
        savedAt: Date.now(),
      }),
    );

    vi.mocked(DriveService.getUploadPartsStatus).mockResolvedValue({
      file_id: "f-mp-1",
      folder_id: "root",
      filename: "big.bin",
      size: totalSize,
      status: "uploading",
      mode: "multipart",
      part_size: partSize,
      total_parts: 3,
      uploaded_parts: [{ PartNumber: 1, ETag: '"etag1"', Size: partSize }],
    });
    vi.mocked(DriveService.getPartUploadUrls).mockResolvedValue({
      file_id: "f-mp-1",
      urls: {
        "2": "https://rustfs.local/part/2",
        "3": "https://rustfs.local/part/3",
      },
    });
    putSpy
      .mockResolvedValueOnce({ headers: { etag: '"etag2"' } })
      .mockResolvedValueOnce({ headers: { etag: '"etag3"' } });

    const conflictErr = Object.assign(new Error("Conflict"), {
      isAxiosError: true,
      response: { status: 409 },
    });
    vi.mocked(DriveService.completeUpload)
      .mockRejectedValueOnce(conflictErr)
      .mockResolvedValueOnce({
        file: { id: "f-mp-1", name: "big.bin", size: totalSize } as never,
        storage: {
          used_bytes: totalSize,
          pending_bytes: 0,
          quota_bytes: 50 * 1024 * 1024,
          available_bytes: 39 * 1024 * 1024,
        },
      });

    const controller = new AbortController();
    const res = await executeResumableUpload({
      file,
      folderId: "root",
      signal: controller.signal,
      onProgress: vi.fn(),
    });

    expect(DriveService.initiateUpload).not.toHaveBeenCalled();
    expect(putSpy).toHaveBeenCalledTimes(2); // Only parts 2 and 3
    expect(DriveService.completeUpload).toHaveBeenCalledTimes(2);
    expect(res.file.id).toBe("f-mp-1");
    expect(localStorage.length).toBe(0);
  });

  it("clears resume keys on cancel and logout", async () => {
    const file = new File(["abc"], "cancel.txt", { type: "text/plain" });
    localStorage.setItem(
      `dropspace_mp_v1:root:${file.name}:${file.size}:${file.lastModified}`,
      "{}",
    );
    vi.mocked(DriveService.abortUpload).mockResolvedValue({
      detail: "Aborted",
      storage: {
        used_bytes: 0,
        pending_bytes: 0,
        quota_bytes: 100,
        available_bytes: 100,
      },
    });

    await cancelUploadSession("f-cancel", file, "root");
    expect(DriveService.abortUpload).toHaveBeenCalledWith("f-cancel");
    expect(localStorage.length).toBe(0);

    localStorage.setItem("dropspace_mp_v1:other", "{}");
    localStorage.setItem("unrelated_key", "keep");
    clearAllResumeEntries();
    expect(localStorage.getItem("dropspace_mp_v1:other")).toBeNull();
    expect(localStorage.getItem("unrelated_key")).toBe("keep");
  });
});
