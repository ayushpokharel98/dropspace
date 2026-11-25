import { Outlet } from "react-router";

export const AuthLayout = () => {
  return (
    <div className="min-w-full min-h-screen bg-blue-400/30 dark:bg-blue-600/40 transition-all duration-500 flex justify-center items-center text-black p-4">
        <div className="max-w-2xl dark:bg-blue-400 rounded-2xl shadow-xl bg-white px-4">
            <Outlet />
        </div>
    </div>
  )
}
