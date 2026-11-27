import { Folder } from "lucide-react";

const NewFolder = () => {
    return (
        <div className="rounded-2xl bg-indigo-400/20 flex flex-col gap-3 justify-center items-center border-2 border-dashed border-brand-cyan">
            <span className="grid size-14 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white shadow-lg shadow-brand-blue/30 hover:scale-105 transition duration-300 active:scale-95">
                <Folder />
            </span>
            <p className="font-semibold">New Folder</p>
        </div>
    )
}

export default NewFolder