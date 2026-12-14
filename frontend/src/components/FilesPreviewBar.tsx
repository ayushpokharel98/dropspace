
import type { FilesPreviewBarProps } from "../../types/File";
import { getFileExtension, getFileSize } from "../../services/fileUtils";

import {
    File,
    FileText,
    FileSpreadsheet,
    Presentation,
    Video,
    X,
} from "lucide-react";
import { Button } from "./Button";

const FilesPreviewBar = ({ previews, handleFileRemove, handleUpload }: FilesPreviewBarProps) => {
    if (!previews.length) return null;

    const getFileIcon = (filename: string) => {
        const extension = getFileExtension(filename);

        switch (extension) {
            case "pdf":
            case "doc":
            case "docx":
            case "txt":
                return FileText;

            case "xls":
            case "xlsx":
            case "csv":
                return FileSpreadsheet;

            case "ppt":
            case "pptx":
                return Presentation;

            default:
                return File;
        }
    };

    return (
        <div className="w-full rounded-2xl bg-accent/10 p-4">
            <p className="text-md font-semibold">
                Selected files
                <span className="ml-2 text-sm font-normal opacity-60">
                    ({previews.length})
                </span>
            </p>

            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {previews.map((file) => {
                    const isImage = file.mimeType.startsWith("image/");
                    const isVideo = file.mimeType.startsWith("video/");
                    const Icon = getFileIcon(file.name);

                    return (
                        <div
                            key={file.id}
                            className="flex min-w-0 flex-col gap-2 rounded-xl bg-accent/20 p-3 relative"
                        >
                            <div className="flex h-24 w-full items-center justify-center overflow-hidden rounded-lg group">
                                {isImage ? (
                                    <img
                                        src={file.url}
                                        alt={file.name}
                                        className="h-full w-full object-cover"
                                    />
                                ) : isVideo ? (
                                    <Video
                                        size={36}
                                        className="opacity-70"
                                    />
                                ) : (
                                    <Icon
                                        size={36}
                                        className="opacity-70"
                                    />
                                )}
                                <div className="absolute right-1 top-1 bg-raised rounded-full p-0.5 sm:hidden sm:group-hover:flex hover:bg-red-500 transition-all duration-400" onClick={()=>handleFileRemove(file.id)}>
                                    <X size={16}/>
                                </div>
                            </div>

                            <div className="min-w-0">
                                <a
                                    href={file.url}
                                    download={file.name}
                                    rel="noopener noreferrer"
                                    title={file.name}
                                    className="block truncate text-sm font-medium hover:underline"
                                >
                                    {file.name}
                                </a>

                                <p className="mt-1 text-xs opacity-60">
                                    {getFileSize(file.size)}
                                </p>
                            </div>
                        </div>
                    );
                })}
            </div>

            <div className="mt-2 w-full place-items-end">
                <Button onClick={handleUpload}>Upload</Button>
            </div>
        </div>
    );
};

export default FilesPreviewBar;
