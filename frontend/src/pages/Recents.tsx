import { useCallback, useEffect, useState } from "react";
import { Clock, Loader2 } from "lucide-react";
import { getRecentFiles } from "../../services/DriveService";
import type { DriveFile } from "../../types/Drive";
import { DriveItemsView } from "../components/drive/DriveItemsView";
import { useDriveItemActions } from "../components/drive/useDriveItemActions";
import { useToast } from "../contexts/ToastContext";
import { useUploads } from "../contexts/UploadContext";

const Recents = () => {
  const { error: showError } = useToast();
  const { driveVersion } = useUploads();
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [loading, setLoading] = useState(true);

  const [refreshTick, setRefreshTick] = useState(0);
  const loadRecent = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    getRecentFiles()
      .then((res) => {
        if (active) setFiles(res.files);
      })
      .catch(() => {
        if (active) showError("Failed to load Recent files.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [showError, driveVersion, refreshTick]);

  const actions = useDriveItemActions(() => loadRecent());

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-24 sm:p-6 sm:pb-10">
      <div className="mb-6">
        <h1 className="flex items-center gap-2 text-xl font-bold text-ink">
          <Clock className="size-5 text-accent" />
          Recent
        </h1>
        <p className="mt-1 text-xs text-ink-muted">
          Your most recently uploaded and modified files across My Drive.
        </p>
      </div>

      {loading ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="size-7 animate-spin text-accent" />
        </div>
      ) : files.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border-2 border-dashed border-line bg-surface/50 px-6 py-16 text-center">
          <span className="grid size-16 place-items-center rounded-2xl bg-accent/10 text-accent">
            <Clock className="size-8" />
          </span>
          <h2 className="mt-4 text-lg font-semibold text-ink">No recent files</h2>
          <p className="mt-1 max-w-sm text-sm text-ink-muted">
            Files you upload to DropSpace will show up here automatically.
          </p>
        </div>
      ) : (
        <DriveItemsView
          folders={[]}
          files={files}
          viewMode="list"
          showLocationBadge
          {...actions}
        />
      )}

      {actions.modals}
    </div>
  );
};

export default Recents;
