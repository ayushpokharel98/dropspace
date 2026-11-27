import Navbar from "../components/Navbar";
import Sidebar from "../components/Sidebar";
import { WelcomeBanner } from "../components/WelcomeBanner";
import { useAuth } from "../contexts/AuthContext";
import UploadDropzone from "../components/UploadDropzone"
import NewFolder from "../components/NewFolder";
import ShareLink from "../components/ShareLink";
import { useState } from "react";
import type { PreviewType } from "../../types/File"
import FilesPreviewBar from "../components/FilesPreviewBar";

const Home = () => {
  const { user } = useAuth();
  const [previews, setPreviews] = useState<PreviewType[] | []>([]);

  return (
    <div className="w-full max-h-screen">
      <Navbar />
      <div className="w-full flex flex-col sm:flex-row-reverse max-h-[calc(100vh-4rem)]">
        <div className="flex flex-col gap-4 flex-1 overflow-y-auto">
          <WelcomeBanner name={user?.first_name} />
          <div className="px-4 grid grid-cols-3 gap-3">
            <UploadDropzone setPreviews={setPreviews} />
            <NewFolder />
            <ShareLink />
          </div>
          <div className="p-4">
            <FilesPreviewBar previews={previews} />
          </div>

        </div>
        <Sidebar />
      </div>
    </div>
  )
}

export default Home