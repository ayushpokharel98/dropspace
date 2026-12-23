import { useState } from "react";
import { UserRound } from "lucide-react";

interface UserAvatarProps {
  name?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
  sizeClass?: string;
  iconSizeClass?: string;
}

export const UserAvatar = ({
  name,
  username,
  avatarUrl,
  sizeClass = "size-8",
  iconSizeClass = "size-4",
}: UserAvatarProps) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (avatarUrl && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={name || username || "User"}
        onError={() => setImgFailed(true)}
        className={`${sizeClass} shrink-0 rounded-full border border-line object-cover`}
      />
    );
  }

  const initialsSource = (name || username || "").trim();
  const initials = initialsSource
    ? initialsSource
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase() ?? "")
        .join("")
    : "";

  return (
    <span
      className={`grid ${sizeClass} shrink-0 place-items-center rounded-full bg-linear-to-br from-brand-cyan via-brand-blue to-brand-violet text-[11px] font-bold text-white`}
    >
      {initials || <UserRound className={iconSizeClass} />}
    </span>
  );
};
