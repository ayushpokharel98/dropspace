import { useState } from "react";
import {
  getFileDownloadUrl,
  shareDriveItem,
  trashFile,
  trashFolder,
  updateFile,
  updateFolder,
} from "../../../services/DriveService";
import {
  canPreviewFile,
  isSafeInlineNativeMime,
} from "../../../services/fileUtils";
import type { DriveFile, DriveFolder } from "../../../types/Drive";
import { useToast } from "../../contexts/ToastContext";
import { useUploads } from "../../contexts/UploadContext";
import {
  FilePreviewModal,
  MoveItemModal,
  RenameModal,
} from "./DriveModals";
import { ShareItemModal } from "./ShareItemModal";

type ActiveRename =
  | { type: "folder"; item: DriveFolder }
  | { type: "file"; item: DriveFile }
  | null;

type ActiveMove =
  | { type: "folder"; item: DriveFolder }
  | { type: "file"; item: DriveFile }
  | null;

type ActiveShare =
  | { type: "folder"; item: DriveFolder }
  | { type: "file"; item: DriveFile }
  | null;

export function useDriveItemActions(onChanged: () => void) {
  const { success, error: showError } = useToast();
  const { bumpDriveVersion } = useUploads();

  const [renameTarget, setRenameTarget] = useState<ActiveRename>(null);
  const [moveTarget, setMoveTarget] = useState<ActiveMove>(null);
  const [shareTarget, setShareTarget] = useState<ActiveShare>(null);
  const [previewFile, setPreviewFile] = useState<DriveFile | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const notifyChange = () => {
    onChanged();
    bumpDriveVersion();
  };

  const handleToggleStarFolder = async (folder: DriveFolder) => {
    try {
      const next = !folder.is_starred;
      await updateFolder(folder.id, { is_starred: next });
      notifyChange();
      success(next ? `Starred "${folder.name}"` : `Removed "${folder.name}" from Starred`);
    } catch {
      showError("Could not update folder.");
    }
  };

  const handleToggleStarFile = async (file: DriveFile) => {
    try {
      const next = !file.is_starred;
      await updateFile(file.id, { is_starred: next });
      notifyChange();
      success(next ? `Starred "${file.name}"` : `Removed "${file.name}" from Starred`);
    } catch {
      showError("Could not update file.");
    }
  };

  const handleTrashFolder = async (folder: DriveFolder) => {
    try {
      await trashFolder(folder.id);
      notifyChange();
      success(`Moved "${folder.name}" to Trash`);
    } catch {
      showError("Could not move folder to Trash.");
    }
  };

  const handleTrashFile = async (file: DriveFile) => {
    try {
      await trashFile(file.id);
      notifyChange();
      success(`Moved "${file.name}" to Trash`);
    } catch {
      showError("Could not move file to Trash.");
    }
  };

  const handleDownloadFile = async (file: DriveFile) => {
    try {
      const res = await getFileDownloadUrl(file.id, false);
      const link = document.createElement("a");
      link.href = res.url;
      link.download = res.filename;
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      showError("Could not download file.");
    }
  };

  const handlePreviewOrDownloadFile = async (file: DriveFile) => {
    if (!canPreviewFile(file.name, file.mime_type)) {
      await handleDownloadFile(file);
      return;
    }
    setPreviewFile(file);
    setPreviewUrl(null);
    try {
      const requestInline = isSafeInlineNativeMime(file.mime_type);
      const res = await getFileDownloadUrl(file.id, requestInline);
      setPreviewUrl(res.url);
    } catch {
      setPreviewFile(null);
      showError("Could not load file preview.");
    }
  };

  const modals = (
    <>
      <RenameModal
        open={Boolean(renameTarget)}
        initialName={renameTarget?.item.name ?? ""}
        itemType={renameTarget?.type ?? "file"}
        onClose={() => setRenameTarget(null)}
        onSubmit={async (newName) => {
          if (!renameTarget) return;
          if (renameTarget.type === "folder") {
            await updateFolder(renameTarget.item.id, { name: newName });
          } else {
            await updateFile(renameTarget.item.id, { name: newName });
          }
          notifyChange();
          success(`Renamed to "${newName}"`);
        }}
      />

      <MoveItemModal
        open={Boolean(moveTarget)}
        itemName={moveTarget?.item.name ?? ""}
        itemType={moveTarget?.type ?? "file"}
        itemId={moveTarget?.item.id ?? ""}
        currentParentId={
          moveTarget?.type === "folder"
            ? moveTarget.item.parent_id
            : (moveTarget?.item.folder_id ?? null)
        }
        onClose={() => setMoveTarget(null)}
        onSubmit={async (targetFolderId) => {
          if (!moveTarget) return;
          if (moveTarget.type === "folder") {
            await updateFolder(moveTarget.item.id, {
              parent_id: targetFolderId,
            });
          } else {
            await updateFile(moveTarget.item.id, {
              folder_id: targetFolderId,
            });
          }
          notifyChange();
          success(`Moved "${moveTarget.item.name}"`);
        }}
      />

      <ShareItemModal
        key={
          shareTarget
            ? `${shareTarget.type}-${shareTarget.item.id}`
            : "share-closed"
        }
        open={Boolean(shareTarget)}
        itemName={shareTarget?.item.name ?? ""}
        itemType={shareTarget?.type ?? "file"}
        itemId={shareTarget?.item.id ?? ""}
        onClose={() => setShareTarget(null)}
        onCopied={() => success("Copied share link to clipboard")}
        onSharesChanged={notifyChange}
        onSubmitPublic={async (payload) => {
          const res = await shareDriveItem(payload);
          success(
            `Created share link for "${shareTarget?.item.name ?? "item"}"`,
          );
          return res;
        }}
      />

      <FilePreviewModal
        open={Boolean(previewFile)}
        filename={previewFile?.name ?? ""}
        mimeType={previewFile?.mime_type ?? ""}
        previewUrl={previewUrl}
        onShare={
          previewFile
            ? () => {
                const fileToShare = previewFile;
                setPreviewFile(null);
                setPreviewUrl(null);
                setShareTarget({ type: "file", item: fileToShare });
              }
            : undefined
        }
        onDownload={() => {
          if (previewFile) void handleDownloadFile(previewFile);
        }}
        onClose={() => {
          setPreviewFile(null);
          setPreviewUrl(null);
        }}
      />
    </>
  );

  return {
    onToggleStarFolder: (f: DriveFolder) => void handleToggleStarFolder(f),
    onRenameFolder: (f: DriveFolder) => setRenameTarget({ type: "folder", item: f }),
    onMoveFolder: (f: DriveFolder) => setMoveTarget({ type: "folder", item: f }),
    onShareFolder: (f: DriveFolder) => setShareTarget({ type: "folder", item: f }),
    onTrashFolder: (f: DriveFolder) => void handleTrashFolder(f),
    onPreviewOrDownloadFile: (f: DriveFile) => void handlePreviewOrDownloadFile(f),
    onDownloadFile: (f: DriveFile) => void handleDownloadFile(f),
    onToggleStarFile: (f: DriveFile) => void handleToggleStarFile(f),
    onRenameFile: (f: DriveFile) => setRenameTarget({ type: "file", item: f }),
    onMoveFile: (f: DriveFile) => setMoveTarget({ type: "file", item: f }),
    onShareFile: (f: DriveFile) => setShareTarget({ type: "file", item: f }),
    onTrashFile: (f: DriveFile) => void handleTrashFile(f),
    modals,
  };
}
