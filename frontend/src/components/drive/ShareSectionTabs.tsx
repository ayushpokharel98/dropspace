import { Link2, Share2, Users } from "lucide-react";
import { NavLink } from "react-router";

const TABS = [
  { label: "Shared with me", to: "/sharedwithme", Icon: Users },
  { label: "Shared by me", to: "/shared-by-me", Icon: Share2 },
  { label: "Shared links", to: "/shared-links", Icon: Link2 },
];

export const ShareSectionTabs = () => (
  <nav
    aria-label="Sharing sections"
    className="mb-5 flex flex-wrap items-center gap-1.5 rounded-2xl border border-line bg-surface p-1 w-fit"
  >
    {TABS.map(({ label, to, Icon }) => (
      <NavLink
        key={to}
        to={to}
        className={({ isActive }) =>
          `inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition ${
            isActive
              ? "bg-raised text-accent shadow-xs"
              : "text-ink-muted hover:text-ink"
          }`
        }
      >
        <Icon className="size-3.5 shrink-0" />
        <span>{label}</span>
      </NavLink>
    ))}
  </nav>
);
