import { useEffect, useRef, useState, type FormEvent } from "react";
import { Bell, ChevronDown, LogOut, Search, UserRound } from "lucide-react";

import mark from "../../src/assets/logo-mark.png";
import { useAuth } from "../contexts/AuthContext";
// import { useClickOutside } from "../../hooks/useClickOutside";
import { ThemeToggle } from "./ThemeToggle";
import { useNavigate } from "react-router";

const Navbar = () => {
  const [open, setOpen] = useState(false);
  const [searchValue, setSearchValue] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const { logout } = useAuth();
  const navigate = useNavigate();

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = searchValue.trim();
    if (q) {
      navigate(`/myfiles?q=${encodeURIComponent(q)}`);
    } else {
      navigate("/myfiles");
    }
  };
  useEffect(()=>{
    const handleClickOutside = (event:MouseEvent) => {
      if(open && menuRef.current && !menuRef.current.contains(event.target as Node)){
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);

    return ()=> document.removeEventListener("mousedown", handleClickOutside)
  }, [open])
  return (
    <header className="sticky top-0 z-40 flex h-16 items-center gap-4 border-b border-line bg-canvas/80 px-4 backdrop-blur-xl sm:px-6">
      {/* Brand: transparent cloud mark + live text, so it stays crisp in both themes */}
      <a href="/" className="flex shrink-0 items-center gap-2.5" aria-label="DropSpace home">
        <img src={mark} alt="" className="h-8 w-auto" />
        <span className="hidden text-lg font-bold tracking-tight sm:block">DropSpace</span>
      </a>

      <form onSubmit={handleSearchSubmit} className="relative mx-auto w-full max-w-xl">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
        <input
          type="search"
          value={searchValue}
          onChange={(e) => setSearchValue(e.target.value)}
          placeholder="Search files and folders"
          className="w-full rounded-2xl border border-line bg-surface py-2.5 pl-11 pr-4 text-sm outline-none transition placeholder:text-ink-muted focus:border-accent focus:ring-4 focus:ring-accent/20"
        />
      </form>

      <div className="flex shrink-0 items-center gap-1">
        <ThemeToggle />

        <button
          aria-label="Notifications"
          className="relative grid size-10 place-items-center rounded-xl text-ink-muted transition hover:bg-surface hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Bell className="size-5" />
          <span className="absolute right-2.5 top-2.5 size-2 rounded-full bg-brand-violet ring-2 ring-canvas" />
        </button>

        <div className="relative ml-1" ref={menuRef}>
          <button
            onClick={() => setOpen((o) => !o)}
            aria-haspopup="menu"
            aria-expanded={open}
            className="flex items-center gap-1.5 rounded-xl p-1 pr-2 transition hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            
          >
            <span className="grid size-8 place-items-center rounded-lg bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-white">
              <UserRound className="size-4" />
            </span>
            <ChevronDown className={`size-4 text-ink-muted transition-transform ${open ? "rotate-180" : ""}`} />
          </button>

          {open && (
            <div
              role="menu"
              className="absolute right-0 top-12 w-48 overflow-hidden rounded-2xl border border-line bg-raised p-1.5 shadow-xl shadow-black/20"
              
            >
              <button role="menuitem" className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition hover:bg-surface" onClick={()=>navigate('/profile')}>
                <UserRound className="size-4 text-ink-muted" /> Profile
              </button>
              <button role="menuitem" className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-red-500 transition hover:bg-red-500/10" onClick={logout}>
                <LogOut className="size-4" /> Log out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};

export default Navbar;