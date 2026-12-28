import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuth, type AuthStatus } from "./auth-context";
import { RequireAuth, RequireRole, RoleRedirect } from "./guards";
import type { Role } from "./roles";

vi.mock("./auth-context", () => ({ useAuth: vi.fn() }));

function renderAt(path: string, status: AuthStatus, roles: Role[] = []) {
  vi.mocked(useAuth).mockReturnValue({
    status,
    user: status === "authenticated"
      ? { userId: "u1", name: "Test", email: null, roles }
      : null,
    hasToken: status === "authenticated",
    signIn: vi.fn(),
    signOut: vi.fn(),
    clearSession: vi.fn(),
    retry: vi.fn(),
  });
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<p>login page</p>} />
        <Route path="/app" element={<RequireAuth />}>
          <Route index element={<RoleRedirect />} />
          <Route element={<RequireRole role="ADMIN" />}>
            <Route path="admin" element={<p>admin area</p>} />
          </Route>
          <Route path="student" element={<p>student area</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("route guards", () => {
  beforeEach(() => vi.mocked(useAuth).mockReset());

  it("shows loading while the session is restored", () => {
    renderAt("/app/student", "loading");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("redirects anonymous visitors to login", () => {
    renderAt("/app/student", "anonymous");
    expect(screen.getByText("login page")).toBeInTheDocument();
  });

  it("renders protected content for a signed-in user", () => {
    renderAt("/app/student", "authenticated", ["STUDENT"]);
    expect(screen.getByText("student area")).toBeInTheDocument();
  });

  it("redirects a user without the role to their own dashboard", () => {
    renderAt("/app/admin", "authenticated", ["STUDENT"]);
    expect(screen.getByText("student area")).toBeInTheDocument();
  });

  it("opens the highest-priority dashboard for a multi-role user", () => {
    renderAt("/app", "authenticated", ["STUDENT", "ADMIN"]);
    expect(screen.getByText("admin area")).toBeInTheDocument();
  });
});
