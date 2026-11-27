import { useEffect, useRef, useState } from "react";

import Navbar from "../components/Navbar";
import Sidebar from "../components/Sidebar";
import { WelcomeBanner } from "../components/WelcomeBanner";
import { useAuth } from "../contexts/AuthContext";

import UploadDropzone from "../components/UploadDropzone";
import NewFolder from "../components/NewFolder";
import ShareLink from "../components/ShareLink";
import FilesPreviewBar from "../components/FilesPreviewBar";

import type {
    PreviewType,
    SelectedFile,
} from "../../types/File";

const Home = () => {
    const { user } = useAuth();

    const [files, setFiles] = useState<SelectedFile[]>([]);
    const [previews, setPreviews] = useState<PreviewType[]>([]);

    const previewsRef = useRef(previews);
    previewsRef.current = previews;

    useEffect(() => {
        return () => {
            previewsRef.current.forEach((preview) => {
                URL.revokeObjectURL(preview.url);
            });
        };
    }, []);

    const handleFileRemove = (id: string): void => {
        const previewToRemove = previews.find(
            (preview) => preview.id === id
        );

        if (!previewToRemove) return;
        setPreviews((prev) =>
            prev.filter((preview) => preview.id !== id)
        );
        setFiles((prev) =>
            prev.filter((selectedFile) => selectedFile.id !== id)
        );
        URL.revokeObjectURL(previewToRemove.url);
    };

    const handleUpload = async (): Promise<void> => {
        if (files.length === 0) return;
        const filesToUpload = files.map(({ file }) => file);

        console.log("Files ready for upload:", filesToUpload);
    };

    return (
        <div className="w-full max-h-screen">
            <Navbar />

            <div className="w-full flex flex-col sm:flex-row-reverse max-h-[calc(100vh-4rem)]">
                <div className="flex flex-col gap-4 flex-1 overflow-y-auto">
                    <WelcomeBanner name={user?.first_name} />

                    <div className="px-4 grid grid-cols-3 gap-3">
                        <UploadDropzone
                            setPreviews={setPreviews}
                            setFiles={setFiles}
                        />

                        <NewFolder />
                        <ShareLink />
                    </div>

                    <div className="p-4">
                        <FilesPreviewBar
                            previews={previews}
                            handleFileRemove={handleFileRemove}
                            handleUpload={handleUpload}
                        />
                    </div>
                </div>

                <Sidebar />
            </div>
        </div>
    );
};

export default Home;
