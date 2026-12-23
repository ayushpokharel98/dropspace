import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { Link } from "react-router";

import { WelcomeBanner } from "../components/WelcomeBanner";
import { useAuth } from "../contexts/AuthContext";
import { useToast } from "../contexts/ToastContext";
import { useUploads } from "../contexts/UploadContext";

import UploadDropzone from "../components/UploadDropzone";
import NewFolder from "../components/NewFolder";
import ShareLink from "../components/ShareLink";
import FilesPreviewBar from "../components/FilesPreviewBar";
import { DriveItemsView } from "../components/drive/DriveItemsView";
import { CreateFolderModal } from "../components/drive/DriveModals";
import { useDriveItemActions } from "../components/drive/useDriveItemActions";

import { createFolder, getFolderContents } from "../../services/DriveService";
import type { DriveFile, DriveFolder } from "../../types/Drive";
import type { PreviewType, SelectedFile } from "../../types/File";

const Home = () => {
  const { user } = useAuth();
  const { success } = useToast();
  const { enqueueUploads, setStorage, driveVersion } = useUploads();

  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [previews, setPreviews] = useState<PreviewType[]>([]);
  const [rootFolders, setRootFolders] = useState<DriveFolder[]>([]);
  const [rootFiles, setRootFiles] = useState<DriveFile[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(true);
  const [showNewFolder, setShowNewFolder] = useState(false);

  const previewsRef = useRef(previews);
  useEffect(() => {
    previewsRef.current = previews;
  }, [previews]);

  useEffect(() => {
    return () => {
      previewsRef.current.forEach((preview) => {
        URL.revokeObjectURL(preview.url);
      });
    };
  }, []);

  const [refreshTick, setRefreshTick] = useState(0);
  const loadRootOverview = useCallback(() => {
    setRefreshTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    getFolderContents("root", { page_size: 8 })
      .then((res) => {
        if (!active) return;
        setRootFolders(res.folders);
        setRootFiles(res.files);
        setStorage(res.storage);
      })
      .catch(() => {
        // Handled gracefully
      })
      .finally(() => {
        if (active) setLoadingDrive(false);
      });
    return () => {
      active = false;
    };
  }, [setStorage, driveVersion, refreshTick]);

  const actions = useDriveItemActions(() => void loadRootOverview());

  const handleFileRemove = (id: string): void => {
    const previewToRemove = previews.find((preview) => preview.id === id);
    if (!previewToRemove) return;

    setPreviews((prev) => prev.filter((preview) => preview.id !== id));
    setFiles((prev) => prev.filter((selectedFile) => selectedFile.id !== id));
    URL.revokeObjectURL(previewToRemove.url);
  };

  const handleUpload = (): void => {
    if (files.length === 0) return;
    const filesToUpload = files.map(({ file }) => file);

    enqueueUploads(filesToUpload, "root", "My Drive");

    previews.forEach((p) => URL.revokeObjectURL(p.url));
    setPreviews([]);
    setFiles([]);
  };

  return (
    <div className="flex flex-1 flex-col gap-5 overflow-y-auto pb-24 sm:pb-10">
      <WelcomeBanner name={user?.first_name} />

      <div className="grid grid-cols-1 gap-3 px-4 sm:grid-cols-3 sm:px-6">
        <UploadDropzone setPreviews={setPreviews} setFiles={setFiles} />
        <NewFolder onClick={() => setShowNewFolder(true)} />
        <ShareLink />
      </div>

      {previews.length > 0 && (
        <div className="px-4 sm:px-6">
          <FilesPreviewBar
            previews={previews}
            handleFileRemove={handleFileRemove}
            handleUpload={handleUpload}
          />
        </div>
      )}

      <div className="space-y-4 px-4 sm:px-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">My Drive</h2>
          <Link
            to="/myfiles"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-accent hover:underline"
          >
            View all <ArrowRight className="size-4" />
          </Link>
        </div>

        {loadingDrive ? (
          <div className="flex h-40 items-center justify-center">
            <Loader2 className="size-6 animate-spin text-accent" />
          </div>
        ) : rootFolders.length === 0 && rootFiles.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-surface/50 p-8 text-center text-sm text-ink-muted">
            Your My Drive is empty. Drop files above or create your first folder to get started!
          </div>
        ) : (
          <DriveItemsView
            folders={rootFolders}
            files={rootFiles}
            {...actions}
          />
        )}
      </div>

      <CreateFolderModal
        open={showNewFolder}
        parentName="My Drive"
        onClose={() => setShowNewFolder(false)}
        onSubmit={async (name) => {
          await createFolder({ name, parent_id: "root" });
          success(`Created folder "${name}" in My Drive`);
          await loadRootOverview();
        }}
      />

      {actions.modals}
    </div>
  );
};

export default Home;
