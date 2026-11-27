import { Link } from "lucide-react";

const ShareLink = () => {
    return (
        <div className="rounded-2xl bg-green-400/20 flex flex-col gap-3 py-8 justify-center items-center border-2 border-dashed border-brand-cyan">
            <span className="grid size-14 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white shadow-lg shadow-brand-blue/30 hover:scale-105 duration-300 active:scale-95">
                <Link />
            </span>
            <p className="font-semibold">Share Link</p>
        </div>
    )
}

export default ShareLink