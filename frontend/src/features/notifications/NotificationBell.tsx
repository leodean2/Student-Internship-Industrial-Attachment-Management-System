import { useQuery } from "@tanstack/react-query";
import { NavLink } from "react-router-dom";
import { api } from "../../api/http";

export function NotificationBell() {
  const { data } = useQuery({
    queryKey: ["notifications", "unread-count"],
    queryFn: () => api<{ count: number }>("GET", "/api/v1/notifications/unread-count"),
    refetchInterval: 60_000,
  });
  const count = data?.count ?? 0;
  return (
    <NavLink
      to="/app/notifications"
      className="nav-link"
      aria-label={count > 0 ? `Notifications, ${count} unread` : "Notifications"}
    >
      Notifications
      {count > 0 && <span className="badge">{count > 99 ? "99+" : count}</span>}
    </NavLink>
  );
}
