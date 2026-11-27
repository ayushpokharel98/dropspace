import { Clock, File, Home, Settings, Star, Trash, Users } from "lucide-react";
import { NavLink } from "react-router";
import useIsMobile from "../../services/useIsMobile"

const Sidebar = () => {
    const isMobile = useIsMobile();
    const sideBarComponents = [
        {
            name: "Home",
            Icon: Home,
            link: "/"
        },
        {
            name: "My Files",
            Icon: File,
            link: "/myfiles"
        },
        {
            name: isMobile ? "Shared" : "Shared with me",
            Icon: Users,
            link: "/sharedwithme"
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
            link: "/settings"
        }
    ]
    return (
        isMobile ? (
            <footer className="w-full items-center justify-center flex fixed bottom-2 text-xs">
                <div className="w-[90%] rounded-2xl bg-slate-100 dark:bg-raised/80 p-2 grid grid-cols-5 gap-2 border border-line">
                    {
                        sideBarComponents.filter((ele)=>!ele.hiddenForMobile).map((ele) => (
                            <NavLink key={ele.name} to={ele.link} className={({ isActive }) => `${isActive && "bg-accent text-white"} p-1.5 font-semibold rounded-2xl flex flex-col items-center gap-3 hover:bg-accent transition duration-300 active:scale-95 hover:text-white`}>
                                <ele.Icon size={18} />
                                {ele.name}
                            </NavLink>
                        ))
                    }
                </div>
            </footer>
        ) : (
            <aside className="flex flex-col p-4 w-55 min-h-[calc(100vh-4rem)] gap-3 border-r border-line overflow-hidden">
                {
                    sideBarComponents.map((ele) => (
                        <NavLink key={ele.name} to={ele.link} className={({ isActive }) => `${isActive && "bg-brand-blue text-white"} p-2 font-semibold rounded-2xl flex items-center gap-3 hover:bg-brand-blue transition duration-300 active:scale-95 hover:text-white`}>
                            <ele.Icon size={18} />
                            {ele.name}
                        </NavLink>
                    ))
                }
            </aside >
        )
    )
}

export default Sidebar