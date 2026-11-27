import type { Dispatch, SetStateAction } from "react";

export interface PreviewType {
    id: string;
    name: string;
    url: string;
    mimeType: string;
    size: number;
}

export interface SelectedFile {
    id: string;
    file: File;
}

export interface UploadDropZoneProps {
    setPreviews: Dispatch<SetStateAction<PreviewType[]>>;
    setFiles: Dispatch<SetStateAction<SelectedFile[]>>;
}

export interface FilesPreviewBarProps {
    previews: PreviewType[];
    handleFileRemove: (id: string) => void;
    handleUpload: () => void;
}