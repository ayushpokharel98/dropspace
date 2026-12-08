import  Sidebar  from "../Sidebar";
import Navbar from "../Navbar";
import { Link, Outlet } from "react-router";
import { useAuth } from "../../contexts/AuthContext";

const MainLayout = () => {
    const {user} = useAuth();
  return (
    <div className="w-full max-h-screen">
      <Navbar />

      <div className="w-full flex flex-col sm:flex-row-reverse max-h-[calc(100vh-4rem)]">
            {
                user?.is_verified ? <Outlet /> : (
                    <div className="flex-1 flex justify-center items-center p-4 min-h-[calc(100vh-4rem)]">
                        <div className="rounded-2xl border border-line bg-raised flex flex-col p-4 text-sm font-semibold text-center justify-center items-center ">
                          Your email has not yet been verified, please verify it before continuing with DropSpace!
                          <Link to={"/profile"} className="p-2 mt-2 rounded-2xl bg-linear-to-r from-brand-blue/60 via-brand-violet/60 to-brand-navy/60 w-18inline-flex items-center justify-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-blue/20 hover:brightness-110 disabled:opacity-60"> Profile </Link>
                        </div>
                    </div>
                )
            }
          <Sidebar />
        </div>
      </div>
  );
};

export default MainLayout;
