import { NavLink, Outlet } from "react-router-dom";

export function UniversityLayout() {
  return (
    <div>
      <nav className="subnav" aria-label="University Supervisor">
        <NavLink end to="/app/university">Dashboard</NavLink>
        <NavLink to="/app/university/attachments">Attachments</NavLink>
        <NavLink to="/app/university/logs">Log review queue</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
