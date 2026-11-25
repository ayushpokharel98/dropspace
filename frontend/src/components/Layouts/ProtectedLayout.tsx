import { Loader } from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import { Navigate, Outlet } from "react-router";

const ProtectedLayout = () => {
    const {isAuthenticated, isLoading} = useAuth();
    if(isLoading){
        return(
            <div className="w-full h-screen flex justify-center items-center">
                <Loader size={40} className="animate-spin"/>
            </div>
        )
    }
    if(!isAuthenticated){
        return <Navigate to={"/login"} replace/>
    }

    return <Outlet />
}

export default ProtectedLayout