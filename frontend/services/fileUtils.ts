export const getFileExtension = (filename: string): string => {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0 || idx === filename.length - 1) return "";
  return filename.slice(idx + 1).toLowerCase();
};

export const getFileSize = (bytes: number): string => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

export const formatSpeed = (bytesPerSecond: number): string => {
  if (bytesPerSecond <= 0) return "0 B/s";
  return `${getFileSize(Math.round(bytesPerSecond))}/s`;
};

export const formatEta = (seconds: number | null): string => {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${seconds}s left`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins < 60) return `${mins}m ${secs}s left`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m left`;
};

export const formatShortDate = (isoDate?: string | null): string => {
  if (!isoDate) return "—";
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
};

const NATIVE_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const NATIVE_VIDEO_MIMES = new Set(["video/mp4", "video/webm"]);
const NATIVE_AUDIO_MIMES = new Set(["audio/mpeg", "audio/wav", "audio/ogg"]);

const OFFICE_ENGINE_EXTENSIONS = new Set([
  // Word & Rich Documents
  "docx",
  "doc",
  "dotx",
  "dot",
  "rtf",
  "odt",
  "fodt",
  "pages",
  // Excel & Spreadsheets
  "xlsx",
  "xls",
  "xlsm",
  "xltx",
  "ods",
  "fods",
  "numbers",
  "csv",
  "tsv",
  // PowerPoint, Presentations & Visio
  "pptx",
  "ppt",
  "ppsx",
  "potx",
  "odp",
  "fodp",
  "key",
  "vsdx",
  "vsdm",
  // Email
  "eml",
  "emlx",
  "msg",
  // Markdown, Text & Diagrams
  "txt",
  "md",
  "markdown",
  "mmd",
  "mermaid",
  "puml",
  "plantuml",
  "gv",
  "svg",
  "svgz",
  // Code & Structured Config
  "js",
  "jsx",
  "ts",
  "tsx",
  "py",
  "json",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "sql",
  "sh",
  "bash",
  "go",
  "rs",
  "java",
  "c",
  "cpp",
  "h",
  "hpp",
  "cs",
  "php",
  "rb",
  "kt",
  "swift",
  "log",
  "ini",
]);

const OFFICE_ENGINE_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/msword",
  "application/rtf",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/vnd.oasis.opendocument.spreadsheet",
  "text/csv",
  "text/tab-separated-values",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-powerpoint",
  "application/vnd.oasis.opendocument.presentation",
  "application/vnd.visio",
  "message/rfc822",
  "text/plain",
  "text/markdown",
  "application/json",
  "application/xml",
  "text/xml",
]);

export type FilePreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "office"
  | null;

export const getFilePreviewKind = (
  filename: string,
  mimeType: string,
): FilePreviewKind => {
  const mime = (mimeType || "").toLowerCase();
  const ext = getFileExtension(filename);

  if (NATIVE_IMAGE_MIMES.has(mime)) return "image";
  if (NATIVE_VIDEO_MIMES.has(mime)) return "video";
  if (NATIVE_AUDIO_MIMES.has(mime)) return "audio";
  if (mime === "application/pdf" || ext === "pdf") return "pdf";

  if (OFFICE_ENGINE_EXTENSIONS.has(ext) || OFFICE_ENGINE_MIMES.has(mime)) {
    return "office";
  }
  return null;
};

export const canPreviewFile = (filename: string, mimeType: string): boolean => {
  return getFilePreviewKind(filename, mimeType) !== null;
};

export const isSafeInlineNativeMime = (mimeType: string): boolean => {
  const mime = (mimeType || "").toLowerCase();
  return (
    NATIVE_IMAGE_MIMES.has(mime) ||
    NATIVE_VIDEO_MIMES.has(mime) ||
    NATIVE_AUDIO_MIMES.has(mime) ||
    mime === "application/pdf"
  );
};

export function mergeUniqueById<T extends { id: string | number }>(
  prev: T[],
  next: T[],
): T[] {
  if (next.length === 0) return prev;
  const seen = new Set(prev.map((item) => item.id));
  const merged = [...prev];
  for (const item of next) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}
