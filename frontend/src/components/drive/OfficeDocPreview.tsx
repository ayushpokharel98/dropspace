import { useState } from "react";
import { AlertTriangle, Download } from "lucide-react";
import { DocViewer } from "@p10node/office-engine";
import { getFileExtension } from "../../../services/fileUtils";
import { useTheme } from "../../contexts/ThemeContext";

interface OfficeDocPreviewProps {
  url: string;
  filename: string;
  onDownload?: () => void;
  allowDownload?: boolean;
}

const OfficeDocPreview = ({
  url,
  filename,
  onDownload,
  allowDownload = true,
}: OfficeDocPreviewProps) => {
  const { isDark } = useTheme();
  const [loadError, setLoadError] = useState<string | null>(null);

  const ext = getFileExtension(filename);
  const forcedLanguage = ext === "html" || ext === "htm" ? "html" : undefined;

  if (loadError) {
    return (
      <div className="flex h-[65vh] w-full flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="grid size-12 place-items-center rounded-2xl bg-amber-500/15 text-amber-500">
          <AlertTriangle className="size-6" />
        </span>
        <p className="text-sm font-semibold text-ink">
          Could not render preview for "{filename}"
        </p>
        <p className="max-w-md text-xs text-ink-muted">{loadError}</p>
        {allowDownload && onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className="mt-2 inline-flex items-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-4 py-2 text-xs font-semibold text-white shadow-md hover:brightness-110"
          >
            <Download className="size-3.5" />
            Download file instead
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="w-full overflow-hidden rounded-lg">
      <DocViewer
        key={url}
        src={url}
        name={filename}
        language={forcedLanguage}
        theme={isDark ? "dark" : "light"}
        editable={false}
        allowEdit={false}
        allowOpen={false}
        allowSave={false}
        fileMenu={false}
        comments={false}
        captureSelectAll={false}
        style={{ height: "68vh", width: "100%" }}
        onError={(err) => {
          setLoadError(
            err?.message ||
              "This file may be password-protected, corrupted, or in an unsupported variant.",
          );
        }}
      />
    </div>
  );
};

export default OfficeDocPreview;
