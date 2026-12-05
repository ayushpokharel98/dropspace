import logo from "../../assets/logo.png";

interface AuthHeaderProps {
  title: string;
  subtitle: string;
}

export const AuthHeader = ({ title, subtitle }: AuthHeaderProps) => (
  <header className="flex flex-col items-center text-center">
    <img
      src={logo}
      alt="DropSpace"
      className="h-24 w-auto object-contain hover:cursor-pointer"
      onClick={()=>window.location.href="/"}
    />
    <div className="">
      <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-blue-950">{title}</h1>
      <p className="text-sm text-slate-500 dark:text-blue-950/80">{subtitle}</p>
    </div>
  </header>
);