import { useState } from "react";
import { Link } from "react-router-dom";
import { StatusBadge } from "../../components/StatusBadge";
import { useCursorList } from "../../hooks/useCursorList";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";
import type { OrgApplicationDto } from "./applications";

const STATUSES = ["APPROVED", "CLAIMED", "ACCEPTED", "DECLINED", "CANCELLED"];

export function OrgApplicationsPage() {
  const [status, setStatus] = useState("APPROVED");
  const list = useCursorList<OrgApplicationDto>(["org", "applications"], "/api/v1/organization/applications", {
    status: status || undefined,
  });
  return (
    <section>
      <h1>Applications</h1>
      <div className="toolbar">
        <label>Status{" "}
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All</option>
            {STATUSES.map((value) => <option key={value} value={value}>{statusBadge(value).label}</option>)}
          </select>
        </label>
      </div>
      {list.isPending && <p role="status">Loading…</p>}
      {list.isError && <p role="alert">{messageFor(list.error)}</p>}
      {list.isSuccess && list.items.length === 0 && <p className="muted">No applications here.</p>}
      {list.items.length > 0 && (
        <table className="table">
          <thead><tr><th>Student</th><th>Course</th><th>Status</th><th>Created</th><th /></tr></thead>
          <tbody>{list.items.map((item) => (
            <tr key={item.id}>
              <td>{item.student.name}</td>
              <td>{item.student.course ?? "—"}</td>
              <td><StatusBadge {...statusBadge(item.status)} /> {item.claimedByMe && <small className="muted">claimed by you</small>}</td>
              <td>{formatDate(item.createdAt)}</td>
              <td><Link to={`/app/organization/applications/${item.id}`}>Open</Link></td>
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
