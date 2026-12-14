import { HardDrive } from "lucide-react";
import { useNavigate } from "react-router";

const ShareLink = () => {
  const navigate = useNavigate();

  return (
    <button
      type="button"
      onClick={() => navigate("/myfiles")}
      className="flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-brand-cyan bg-emerald-400/15 p-6 transition hover:bg-emerald-400/25"
    >
      <span className="grid size-14 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white shadow-lg shadow-brand-blue/30 transition duration-300 hover:scale-105 active:scale-95">
        <HardDrive />
      </span>
      <p className="font-semibold">Open My Drive</p>
      <p className="text-center text-xs text-ink-muted">
        Browse all folders & files
      </p>
    </button>
  );
};

export default ShareLink;
