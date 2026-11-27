import { UploadCloud } from "lucide-react";
import { useRef, useState, type ChangeEvent, type DragEvent} from "react";
import type { PreviewType, SelectedFile, UploadDropZoneProps } from "../../types/File";

const UploadDropzone = ({
    setPreviews,
    setFiles,
}: UploadDropZoneProps) => {
    const [dragging, setDragging] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    const handleFilesSelected = (selectedFiles: File[]) => {
        if (selectedFiles.length === 0) return;

        const newFiles: SelectedFile[] = selectedFiles.map((file) => ({
            id: crypto.randomUUID(),
            file,
        }));

        const newPreviews: PreviewType[] = newFiles.map(
            ({ id, file }) => ({
                id,
                name: file.name,
                url: URL.createObjectURL(file),
                mimeType: file.type,
                size: file.size,
            })
        );

        setFiles((prev) => [...prev, ...newFiles]);
        setPreviews((prev) => [...prev, ...newPreviews]);
    };

    const handleDrop = (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setDragging(false);

        const selectedFiles = Array.from(e.dataTransfer.files);

        handleFilesSelected(selectedFiles);
    };

    const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
        const selectedFiles = Array.from(e.target.files ?? []);

        handleFilesSelected(selectedFiles);

        e.target.value = "";
    };

    return (
        <div
            className={`rounded-2xl bg-accent/10 flex flex-col gap-3 justify-center items-center border-2 border-dashed border-brand-cyan p-6 transition ${
                dragging
                    ? "border-brand-blue bg-accent/30"
                    : ""
            }`}
            onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
            }}
            onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragging(false);
                }
            }}
            onDrop={handleDrop}
        >
            <button
                type="button"
                className="grid size-14 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white shadow-lg shadow-brand-blue/30 hover:scale-105 transition duration-300 active:scale-95"
                onClick={() => inputRef.current?.click()}
            >
                <UploadCloud />
            </button>

            <p className="font-semibold">Upload Files</p>

            <p className="text-xs text-ink-muted text-center">
                Drag files here or click to browse
            </p>

            <input
                ref={inputRef}
                type="file"
                hidden
                multiple
                onChange={handleChange}
            />
        </div>
    );
};

export default UploadDropzone;
