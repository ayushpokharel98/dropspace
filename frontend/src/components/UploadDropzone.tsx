import { UploadCloud } from "lucide-react";
import { useRef, useState } from "react";

const UploadDropzone = () => {
    const [dragging, setDragging] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    return (
        <div
            className={`rounded-2xl bg-accent/10 flex flex-col gap-3 p-8 justify-center items-center border-2 border-dashed border-line ${dragging && "border-brand-blue bg-accent/30"}`}
            onDragOver={()=>setDragging(true)}
            onDragLeave={()=>setDragging(false)}
        >
            <span className="grid size-14 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white shadow-lg shadow-brand-blue/30 hover:scale-105 transition duration-300">
                <UploadCloud />
            </span>
            <p className="font-semibold">Upload Files</p>

            <input ref={inputRef} type="file" hidden multiple/>
        </div>
    )
}

export default UploadDropzone 