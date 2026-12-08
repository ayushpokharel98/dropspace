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
