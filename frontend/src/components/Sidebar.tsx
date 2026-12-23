import {
  Clock,
  Cloud,
  HardDrive,
  Home,
  Link2,
  Settings,
  Share2,
  Star,
  Trash,
  Users,
} from "lucide-react";
import { NavLink } from "react-router";
import { getFileSize } from "../../services/fileUtils";
import useIsMobile from "../../services/useIsMobile";
import { useUploads } from "../contexts/UploadContext";

const Sidebar = () => {
  const isMobile = useIsMobile();
  const { storage } = useUploads();

  const sideBarComponents = [
    {
      name: "Home",
      Icon: Home,
      link: "/",
      end: true,
    },
    {
      name: isMobile ? "Drive" : "My Drive",
      Icon: HardDrive,
      link: "/myfiles",
    },
    {
      name: isMobile ? "Shared" : "Shared with me",
      Icon: Users,
      link: "/sharedwithme",
    },
    {
      name: "Shared by me",
      Icon: Share2,
      link: "/shared-by-me",
      hiddenForMobile: true,
    },
    {
      name: isMobile ? "Links" : "Shared links",
      Icon: Link2,
      link: "/shared-links",
    },
    {
      name: "Recent",
      Icon: Clock,
      link: "/recent",
      hiddenForMobile: true,
    },
    {
      name: "Starred",
      Icon: Star,
      link: "/starred",
      hiddenForMobile: true,
    },
    {
      name: "Trash",
      Icon: Trash,
      link: "/trash",
    },
    {
      name: "Settings",
      Icon: Settings,
      link: "/profile",
    },
  ];

  const usedBytes = storage?.used_bytes ?? 0;
  const quotaBytes = storage?.quota_bytes ?? 15 * 1024 * 1024 * 1024;
  const usedPercent =
    quotaBytes > 0 ? Math.min(100, (usedBytes / quotaBytes) * 100) : 0;

  return isMobile ? (
    <footer className="fixed bottom-2 z-30 flex w-full items-center justify-center text-xs">
      <div className="grid w-[92%] grid-cols-6 gap-1 rounded-2xl border border-line bg-slate-100/95 p-2 backdrop-blur-md dark:bg-raised/90">
        {sideBarComponents
          .filter((ele) => !ele.hiddenForMobile)
          .map((ele) => (
            <NavLink
              key={ele.name}
              to={ele.link}
              end={ele.end}
              className={({ isActive }) =>
                `${
                  isActive ? "bg-accent text-white" : "text-ink"
                } flex flex-col items-center gap-1.5 rounded-xl p-1.5 font-semibold transition duration-300 hover:bg-accent hover:text-white active:scale-95`
              }
            >
              <ele.Icon size={18} />
              {ele.name}
            </NavLink>
          ))}
      </div>
    </footer>
  ) : (
    <aside className="flex min-h-[calc(100vh-4rem)] w-60 shrink-0 flex-col justify-between border-r border-line p-4">
      <nav className="flex flex-col gap-2">
        {sideBarComponents.map((ele) => (
          <NavLink
            key={ele.name}
            to={ele.link}
            end={ele.end}
            className={({ isActive }) =>
              `${
                isActive ? "bg-brand-blue text-white shadow-md shadow-brand-blue/20" : "text-ink"
              } flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-semibold transition duration-200 hover:bg-brand-blue hover:text-white active:scale-98`
            }
          >
            <ele.Icon size={18} />
            {ele.name}
          </NavLink>
        ))}
      </nav>

      {/* Storage Quota Meter */}
      <div className="mt-6 rounded-2xl border border-line bg-surface p-3.5">
        <div className="flex items-center gap-2 text-xs font-semibold text-ink">
          <Cloud className="size-4 text-accent" />
          <span>Storage</span>
        </div>
        <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-line">
          <div
            className="h-full bg-linear-to-r from-brand-cyan via-brand-blue to-brand-violet transition-all duration-300"
            style={{ width: `${Math.max(usedBytes > 0 ? 2 : 0, usedPercent)}%` }}
          />
        </div>
        <p className="mt-2 text-[11px] text-ink-muted">
          <span className="font-semibold text-ink">{getFileSize(usedBytes)}</span>{" "}
          of {getFileSize(quotaBytes)} used
        </p>
      </div>
    </aside>
  );
};

export default Sidebar;
