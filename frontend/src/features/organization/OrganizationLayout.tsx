import { NavLink, Outlet } from "react-router-dom";

export function OrganizationLayout() {
  return (
    <div>
      <nav className="subnav" aria-label="Organization Supervisor">
        <NavLink end to="/app/organization">Dashboard</NavLink>
        <NavLink to="/app/organization/applications">Applications</NavLink>
        <NavLink to="/app/organization/attachments">Attachments</NavLink>
        <NavLink to="/app/organization/log-verification">Log verification</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
