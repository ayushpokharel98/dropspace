import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import ResetPassword from "../pages/ResetPassword";
import { VerifyEmail } from "../pages/VerifyEmail";
import { ConfirmEmailChange } from "../pages/ConfirmEmailChange";
import * as AuthService from "../../services/AuthService";

vi.mock("../contexts/AuthContext", () => ({
  useAuth: () => ({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
    updateUser: vi.fn(),
  }),
}));

describe("Auth token flows", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("ResetPassword reads hash token synchronously and renders form without premature redirect", () => {
    render(
      <MemoryRouter initialEntries={["/reset-password#token=abc123token"]}>
        <Routes>
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: /reset your password/i })).toBeInTheDocument();
    expect(screen.queryByText("Login Page")).not.toBeInTheDocument();
  });

  it("ResetPassword redirects to /login when token hash is missing", () => {
    render(
      <MemoryRouter initialEntries={["/reset-password"]}>
        <Routes>
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText("Login Page")).toBeInTheDocument();
  });

  it("VerifyEmail works unauthenticated and redirects to /login after confirmation", async () => {
    const spy = vi
      .spyOn(AuthService, "confirmMailVerification")
      .mockResolvedValue({ detail: "Verified" });

    render(
      <MemoryRouter initialEntries={["/verify-email#token=verify-xyz"]}>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(spy).toHaveBeenCalledWith("verify-xyz"));
    await waitFor(() => expect(screen.getByText("Login Page")).toBeInTheDocument());
  });

  it("ConfirmEmailChange confirms hash token and redirects cleanly", async () => {
    const spy = vi
      .spyOn(AuthService, "confirmEmailChange")
      .mockResolvedValue({ detail: "Updated" });

    render(
      <MemoryRouter initialEntries={["/confirm-email-change#token=change-999"]}>
        <Routes>
          <Route path="/confirm-email-change" element={<ConfirmEmailChange />} />
          <Route path="/login" element={<div>Login Page</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(spy).toHaveBeenCalledWith("change-999"));
    await waitFor(() => expect(screen.getByText("Login Page")).toBeInTheDocument());
  });
});
