import { useRef } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/auth-context";
import { ROLES, ROLE_LABEL, ROLE_PATH } from "../auth/roles";
import { NotificationBell } from "../features/notifications/NotificationBell";
import "../shell.css";

export function AppLayout() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const signingOut = useRef(false);
  const roles = ROLES.filter((role) => user?.roles.includes(role));

  async function handleSignOut() {
    if (signingOut.current) return;
    signingOut.current = true;
    await signOut();
    navigate("/login", { replace: true });
  }

  return (
    <div className="shell">
      <header className="shell-header">
        <strong className="brand">Attachment Management</strong>
        <nav aria-label="Main">
          {roles.map((role) => (
            <NavLink
              key={role}
              to={`/app/${ROLE_PATH[role]}`}
              className="nav-link"
            >
              {ROLE_LABEL[role]}
            </NavLink>
          ))}
          <NotificationBell />
        </nav>
        <div className="shell-user">
          <span>{user?.name ?? user?.email ?? "Signed in"}</span>
          <button type="button" onClick={() => void handleSignOut()}>
            Sign out
          </button>
        </div>
      </header>
      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  );
}
