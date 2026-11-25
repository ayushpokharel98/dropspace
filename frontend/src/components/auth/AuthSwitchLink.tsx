import { Link } from "react-router";

interface AuthSwitchLinkProps {
  prompt: string;
  to: string;
  action: string;
}

export const AuthSwitchLink = ({ prompt, to, action }: AuthSwitchLinkProps) => (
  <p className="text-center text-sm text-slate-600 dark:text-blue-950">
    {prompt}{" "}
    <Link to={to} className="font-semibold text-blue-600 hover:underline dark:text-blue-950 dark:underline">
      {action}
    </Link>
  </p>
);