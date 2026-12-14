import { FolderPlus } from "lucide-react";

interface NewFolderProps {
  onClick?: () => void;
}

const NewFolder = ({ onClick }: NewFolderProps) => {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-brand-cyan bg-indigo-400/15 p-6 transition hover:bg-indigo-400/25"
    >
      <span className="grid size-14 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white shadow-lg shadow-brand-blue/30 transition duration-300 hover:scale-105 active:scale-95">
        <FolderPlus />
      </span>
      <p className="font-semibold">New Folder</p>
      <p className="text-center text-xs text-ink-muted">
        Organize inside My Drive
      </p>
    </button>
  );
};

export default NewFolder;
