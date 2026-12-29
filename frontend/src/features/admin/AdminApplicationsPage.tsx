import { useState } from "react";
import { Link } from "react-router-dom";
import { StatusBadge } from "../../components/StatusBadge";
import { useCursorList } from "../../hooks/useCursorList";
import { formatDate, pickName } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";
import { APPLICATION_STATUSES, type AdminApplicationDto } from "./applications";

export function AdminApplicationsPage() {
  const [status, setStatus] = useState("");
  const list = useCursorList<AdminApplicationDto>(["admin", "applications"], "/api/v1/admin/applications", {
    status: status || undefined,
  });
  return (
    <section>
      <h1>Applications</h1>
      <div className="toolbar">
        <label>Status{" "}
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All</option>
            {APPLICATION_STATUSES.map((value) => (
              <option key={value} value={value}>{statusBadge(value).label}</option>
            ))}
          </select>
        </label>
        <Link to="/app/admin/applications/new" className="button-link">Create for a student</Link>
      </div>
      {list.isPending && <p role="status">Loading…</p>}
      {list.isError && <p role="alert">{messageFor(list.error)}</p>}
      {list.isSuccess && list.items.length === 0 && <p className="muted">No applications match.</p>}
      {list.items.length > 0 && (
        <table className="table">
          <thead><tr><th>Student</th><th>Organization</th><th>Status</th><th>Created</th><th /></tr></thead>
          <tbody>{list.items.map((item) => (
            <tr key={item.id}>
              <td>{pickName(item.student)}</td>
              <td>{pickName(item.organization)}</td>
              <td><StatusBadge {...statusBadge(item.status)} /></td>
              <td>{formatDate(item.createdAt)}</td>
              <td><Link to={`/app/admin/applications/${item.id}`}>Open</Link></td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {list.hasNextPage && (
        <button type="button" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>Load more</button>
      )}
    </section>
  );
}
