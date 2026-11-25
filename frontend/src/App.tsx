import { createBrowserRouter } from "react-router";
import Home from "../src/pages/Home"
import { Login } from "../src/pages/Login"
import { AuthLayout } from "./components/Layouts/AuthLayout";
import { Signup } from "./pages/Signup";
import ProtectedLayout from "./components/Layouts/ProtectedLayout";
import GuestLayout from "./components/Layouts/GuestLayout";
const router = createBrowserRouter([
  {
    Component: ProtectedLayout,
    children:
      [
        {
          path: "/",
          Component: Home
        }
      ]
  },
  {
    Component: GuestLayout,
    children: [
      {
        Component: AuthLayout,
        children: [
          { path: "/login", Component: Login },
          { path: "/signup", Component: Signup }
        ]
      }
    ]
  }
])

export default router;