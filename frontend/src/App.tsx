import { createBrowserRouter } from "react-router";
import Home from "../src/pages/Home";
import { Login } from "../src/pages/Login";
import { AuthLayout } from "./components/Layouts/AuthLayout";
import { Signup } from "./pages/Signup";
import ProtectedLayout from "./components/Layouts/ProtectedLayout";
import GuestLayout from "./components/Layouts/GuestLayout";
import Profile from "./pages/Profile";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import MainLayout from "./components/Layouts/MainLayout";
import { VerifyEmail } from "./pages/VerifyEmail";
import MyFiles from "./pages/MyFiles";
import SharedWithMe from "./pages/SharedWithMe";
import SharedWithMeDetail from "./pages/SharedWithMeDetail";
import SharedByMe from "./pages/SharedByMe";
import SharedLinks from "./pages/SharedLinks";
import Recents from "./pages/Recents";
import Starred from "./pages/Starred";
import Trash from "./pages/Trash";
import PublicSharedItem from "./pages/PublicSharedItem";
const router = createBrowserRouter([
  {
    Component: ProtectedLayout,
    children: [
      {
        Component: MainLayout,
        children: [
          {
            path: "/",
            Component: Home,
          },
          {
            path: "/myfiles",
            Component: MyFiles,
          },
          {
            path: "/myfiles/folders/:folderId",
            Component: MyFiles,
          },
          {
            path: "/sharedwithme",
            Component: SharedWithMe,
          },
          {
            path: "/sharedwithme/:shareId",
            Component: SharedWithMeDetail,
          },
          {
            path: "/shared-by-me",
            Component: SharedByMe,
          },
          {
            path: "/shared-links",
            Component: SharedLinks,
          },
          {
            path: "/recent",
            Component: Recents,
          },
          {
            path: "/starred",
            Component: Starred,
          },
          {
            path: "/trash",
            Component: Trash,
          },
        ],
      },
      {
        path: "/profile",
        Component: Profile,
      },
      {
        path: "/verify-email",
        Component: VerifyEmail,
      }
    ],
  },
  {
    path: "/shared/:token",
    Component: PublicSharedItem,
  },
  {
    Component: GuestLayout,
    children: [
      {
        Component: AuthLayout,
        children: [
          { path: "/login", Component: Login },
          { path: "/signup", Component: Signup },
          { path: "/forgot-password", Component: ForgotPassword },
          { path: "/reset-password", Component: ResetPassword },
        ],
      },
    ],
  },
]);

export default router;
