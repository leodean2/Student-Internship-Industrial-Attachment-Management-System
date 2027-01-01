import { NavLink, Outlet } from "react-router-dom";

export function StudentLayout() {
  return (
    <div>
      <nav className="subnav" aria-label="Student">
        <NavLink end to="/app/student">Dashboard</NavLink>
        <NavLink to="/app/student/profile">Profile</NavLink>
        <NavLink to="/app/student/applications">Applications</NavLink>
        <NavLink to="/app/student/attachments">Attachments & logs</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
