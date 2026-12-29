import { useState } from "react";
import { Link } from "react-router-dom";
import { StatusBadge } from "../../components/StatusBadge";
import { useCursorList } from "../../hooks/useCursorList";
import { formatDate, pickName } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";

export interface AdminAttachmentDto {
  id: string;
  status: string;
  outcome?: string | null;
  startDate: string;
  endDate: string;
  student?: unknown;
  organization?: unknown;
  organizationSupervisor?: unknown;
  universitySupervisor?: unknown;
}

const STATUSES = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING", "COMPLETED", "ENDED_EARLY"];

export function AdminAttachmentsPage() {
  const [status, setStatus] = useState("");
  const [unassigned, setUnassigned] = useState(false);
  const list = useCursorList<AdminAttachmentDto>(["admin", "attachments"], "/api/v1/admin/attachments", {
    status: status || undefined,
    unassigned: unassigned ? "true" : undefined,
  });
  return (
    <section>
      <h1>Attachments</h1>
      <div className="toolbar">
        <label>Status{" "}
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">All</option>
            {STATUSES.map((value) => <option key={value} value={value}>{statusBadge(value).label}</option>)}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={unassigned} onChange={(event) => setUnassigned(event.target.checked)} />
          Without a University Supervisor
        </label>
      </div>
      {list.isPending && <p role="status">Loading…</p>}
      {list.isError && <p role="alert">{messageFor(list.error)}</p>}
      {list.isSuccess && list.items.length === 0 && <p className="muted">No attachments match.</p>}
      {list.items.length > 0 && (
        <table className="table">
          <thead><tr><th>Student</th><th>Organization</th><th>Status</th><th>Dates</th><th>University Supervisor</th><th /></tr></thead>
          <tbody>{list.items.map((item) => (
            <tr key={item.id}>
              <td>{pickName(item.student)}</td>
              <td>{pickName(item.organization)}</td>
              <td><StatusBadge {...statusBadge(item.status)} /></td>
              <td>{formatDate(item.startDate)} to {formatDate(item.endDate)}</td>
              <td>{pickName(item.universitySupervisor)}</td>
              <td><Link to={`/app/admin/attachments/${item.id}`}>Open</Link></td>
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
