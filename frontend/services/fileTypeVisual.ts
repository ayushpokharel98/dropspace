import {
  Archive,
  File,
  FileCode,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Presentation,
} from "lucide-react";
import { getFileExtension } from "../services/fileUtils";

export function getFileTypeVisual(filename: string, mimeType: string) {
  const mime = mimeType.toLowerCase();
  const ext = getFileExtension(filename);

  if (mime.startsWith("image/")) {
    return { Icon: ImageIcon, color: "text-pink-500 bg-pink-500/10" };
  }

  if (mime.startsWith("video/")) {
    return { Icon: Film, color: "text-purple-500 bg-purple-500/10" };
  }

  if (mime.startsWith("audio/")) {
    return { Icon: Music, color: "text-amber-500 bg-amber-500/10" };
  }

  if (
    mime === "application/pdf" ||
    ["doc", "docx", "dotx", "rtf", "odt", "pages", "txt", "md", "markdown"].includes(ext)
  ) {
    return { Icon: FileText, color: "text-blue-500 bg-blue-500/10" };
  }

  if (["xls", "xlsx", "xlsm", "ods", "numbers", "csv", "tsv"].includes(ext)) {
    return { Icon: FileSpreadsheet, color: "text-emerald-500 bg-emerald-500/10" };
  }

  if (["ppt", "pptx", "ppsx", "odp", "key", "vsdx"].includes(ext)) {
    return { Icon: Presentation, color: "text-rose-500 bg-rose-500/10" };
  }

  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) {
    return { Icon: Archive, color: "text-orange-500 bg-orange-500/10" };
  }

  if (["js", "ts", "tsx", "py", "json", "html", "css"].includes(ext)) {
    return { Icon: FileCode, color: "text-cyan-500 bg-cyan-500/10" };
  }

  return { Icon: File, color: "text-ink-muted bg-surface" };
}
