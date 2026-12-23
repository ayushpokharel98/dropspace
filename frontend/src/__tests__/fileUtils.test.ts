import { describe, expect, it } from "vitest";
import {
  canPreviewFile,
  formatEta,
  formatSpeed,
  getFileExtension,
  getFilePreviewKind,
  getFileSize,
  isSafeInlineNativeMime,
  mergeUniqueById,
} from "../../services/fileUtils";

describe("fileUtils", () => {
  it("extracts extensions safely", () => {
    expect(getFileExtension("report.PDF")).toBe("pdf");
    expect(getFileExtension("archive.tar.gz")).toBe("gz");
    expect(getFileExtension("README")).toBe("");
    expect(getFileExtension(".env")).toBe("");
  });

  it("formats sizes, speeds, and ETA", () => {
    expect(getFileSize(500)).toBe("500 B");
    expect(getFileSize(2048)).toBe("2.0 KB");
    expect(getFileSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatSpeed(0)).toBe("0 B/s");
    expect(formatEta(null)).toBe("");
    expect(formatEta(45)).toBe("45s left");
    expect(formatEta(125)).toBe("2m 5s left");
  });

  it("classifies preview kinds and inline safety correctly", () => {
    expect(getFilePreviewKind("pic.png", "image/png")).toBe("image");
    expect(getFilePreviewKind("doc.pdf", "application/pdf")).toBe("pdf");
    expect(
      getFilePreviewKind(
        "sheet.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
    ).toBe("office");
    expect(getFilePreviewKind("binary.bin", "application/octet-stream")).toBeNull();
    expect(canPreviewFile("notes.md", "text/plain")).toBe(true);
    expect(isSafeInlineNativeMime("image/webp")).toBe(true);
    expect(isSafeInlineNativeMime("text/html")).toBe(false);
    expect(isSafeInlineNativeMime("image/svg+xml")).toBe(false);
  });

  it("merges paginated arrays without duplicates", () => {
    const prev = [{ id: "1", name: "a" }, { id: "2", name: "b" }];
    const next = [{ id: "2", name: "b-dup" }, { id: "3", name: "c" }];
    expect(mergeUniqueById(prev, next)).toEqual([
      { id: "1", name: "a" },
      { id: "2", name: "b" },
      { id: "3", name: "c" },
    ]);
  });
});
