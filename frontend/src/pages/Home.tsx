import Navbar from "../components/Navbar";
import Sidebar from "../components/Sidebar";
import { WelcomeBanner } from "../components/WelcomeBanner";
import { useAuth } from "../contexts/AuthContext";
import UploadDropzone from "../components/UploadDropzone"
import NewFolder from "../components/NewFolder";
import ShareLink from "../components/ShareLink";

const Home = () => {
  const { user } = useAuth();

  return (
    <div className="w-full h-screen ">
      <Navbar />
      <div className="w-full flex flex-col sm:flex-row-reverse">
        <div className="flex flex-col gap-4 flex-1">
          <WelcomeBanner name={user?.first_name} />
          <div className="px-4 grid grid-cols-3 gap-3">
            <UploadDropzone />
            <NewFolder />
            <ShareLink />
          </div>

        </div>
        <Sidebar />
      </div>
    </div>
  )
}

export default Home