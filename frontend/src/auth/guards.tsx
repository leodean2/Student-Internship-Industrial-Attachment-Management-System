import { Navigate, Outlet, useLocation } from "react-router-dom";
import { FullPageMessage } from "../components/FullPageMessage";
import { useAuth } from "./auth-context";
import { ROLE_PATH, primaryRole, type Role } from "./roles";

function SessionPending() {
  const { status, retry } = useAuth();
  if (status === "unavailable") {
    return (
      <FullPageMessage title="Cannot reach the server">
        <p>Check your connection and try again.</p>
        <button type="button" onClick={retry}>Try again</button>
      </FullPageMessage>
    );
  }
  return <FullPageMessage title="Loading…" />;
}

export function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === "loading" || status === "unavailable") {
    return <SessionPending />;
  }
  if (status !== "authenticated") {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <Outlet />;
}

export function RequireRole({ role }: { role: Role }) {
  const { user } = useAuth();
  if (!user?.roles.includes(role)) return <Navigate to="/app" replace />;
  return <Outlet />;
}

export function RoleRedirect() {
  const { user } = useAuth();
  const role = user ? primaryRole(user.roles) : null;
  if (!role) {
    return (
      <FullPageMessage title="No access yet">
        <p>Your account has no role assigned. Please contact an administrator.</p>
      </FullPageMessage>
    );
  }
  return <Navigate to={`/app/${ROLE_PATH[role]}`} replace />;
}

export function RootRedirect() {
  const { status } = useAuth();
  if (status === "loading" || status === "unavailable") {
    return <SessionPending />;
  }
  return <Navigate to={status === "authenticated" ? "/app" : "/login"} replace />;
}
