import { UploadCloud } from "lucide-react";
import { useRef, useState, type ChangeEvent, type DragEvent, type InputEvent } from "react";
import type { PreviewType, UploadDropZoneProps } from "../../types/File";

const UploadDropzone = ({ setPreviews }: UploadDropZoneProps) => {
    const [dragging, setDragging] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    const renderPreviews = (selectedFiles: FileList | null): void => {
        if(!selectedFiles?.length) return;
        const newPreviews: PreviewType[] = Array.from(selectedFiles).map((file) => ({
            name: file.name,
            url: URL.createObjectURL(file),
            mimeType: file.type,
            size: file.size
        }));
        setPreviews((prev) => [...prev, ...newPreviews]);
    }

    const handleDrop = (e: DragEvent) => {
        e.preventDefault();
        setDragging(false);
        const selectedFiles = e.dataTransfer.files;
        renderPreviews(selectedFiles);
    }

    const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
        e.preventDefault();
        const selectedFiles = e.target.files;
        renderPreviews(selectedFiles);
    }
    return (
        <div
            className={`rounded-2xl bg-accent/10 flex flex-col gap-3 justify-center items-center border-2 border-dashed border-brand-cyan ${dragging && "border-brand-blue bg-accent/30"}`}
            onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
        >
            <span className="grid size-14 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white shadow-lg shadow-brand-blue/30 hover:scale-105 transition duration-300" onClick={() => inputRef.current?.click()} >
                <UploadCloud />
            </span>
            <p className="font-semibold">Upload Files</p>

            <input ref={inputRef} type="file" hidden multiple onChange={handleChange} />
        </div>
    )
}

export default UploadDropzone 