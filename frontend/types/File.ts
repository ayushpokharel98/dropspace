import type { Dispatch, SetStateAction } from "react";

export interface PreviewType {
    name: string;
    url: string;
    mimeType: string;
    size: number;
}

export interface UploadDropZoneProps {
    setPreviews: Dispatch<SetStateAction<PreviewType[]>>;
}

export interface FilesPreviewBarProps {
    previews: PreviewType[];
}