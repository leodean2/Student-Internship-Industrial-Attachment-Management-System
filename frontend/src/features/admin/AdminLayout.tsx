import { NavLink, Outlet } from "react-router-dom";

export function AdminLayout() {
  return (
    <div>
      <nav className="subnav" aria-label="Admin">
        <NavLink end to="/app/admin">Dashboard</NavLink>
        <NavLink to="/app/admin/applications">Applications</NavLink>
        <NavLink to="/app/admin/attachments">Attachments</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
