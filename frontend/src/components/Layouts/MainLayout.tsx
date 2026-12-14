import Sidebar from "../Sidebar";
import Navbar from "../Navbar";
import { Link, Outlet } from "react-router";
import { useAuth } from "../../contexts/AuthContext";
import { UploadProvider } from "../../contexts/UploadContext";
import { UploadProgressTray } from "../drive/UploadProgressTray";

const MainLayout = () => {
  const { user } = useAuth();

  return (
    <UploadProvider>
      <div className="max-h-screen w-full">
        <Navbar />

        <div className="flex max-h-[calc(100vh-4rem)] w-full flex-col sm:flex-row-reverse">
          {user?.is_verified ? (
            <Outlet />
          ) : (
            <div className="flex min-h-[calc(100vh-4rem)] flex-1 items-center justify-center p-4">
              <div className="flex flex-col items-center justify-center rounded-2xl border border-line bg-raised p-6 text-center text-sm font-semibold">
                Your email has not yet been verified. Please verify it before
                continuing with DropSpace!
                <Link
                  to="/profile"
                  className="mt-3 inline-flex items-center justify-center gap-2 rounded-xl bg-linear-to-r from-brand-blue to-brand-violet px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-brand-blue/20 hover:brightness-110"
                >
                  Go to Profile
                </Link>
              </div>
            </div>
          )}
          <Sidebar />
        </div>

        {user?.is_verified && <UploadProgressTray />}
      </div>
    </UploadProvider>
  );
};

export default MainLayout;
