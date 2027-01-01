import { Link } from "react-router-dom";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { useCursorList } from "../../hooks/useCursorList";

interface DashboardAttachment {
  id: string;
  status: string;
  startDate: string;
  endDate: string;
  organizationName: string;
  student: { name: string; registrationNumber: string | null };
}

export function UniversityAttachmentsPage() {
  const list = useCursorList<DashboardAttachment>(
    ["university", "attachments"],
    "/api/v1/university/attachments",
  );
  if (list.isPending) return <p role="status">Loading…</p>;
  if (list.isError) return <p role="alert">{messageFor(list.error)}</p>;
  const items = list.items;

  return (
    <section>
      <h1>Assigned attachments</h1>
      {items.length === 0 && <p className="muted">No attachments are assigned to you.</p>}
      {items.length > 0 && (
        <table className="table">
          <thead><tr><th>Student</th><th>Registration</th><th>Organization</th><th>Status</th><th>Dates</th><th /></tr></thead>
          <tbody>          {items.map((item) => (
            <tr key={item.id}>
              <td>{item.student.name}</td>
              <td>{item.student.registrationNumber ?? "—"}</td>
              <td>{item.organizationName}</td>
              <td>{item.status}</td>
              <td>{formatDate(item.startDate)} to {formatDate(item.endDate)}</td>
              <td><Link to={`/app/university/attachments/${item.id}`}>Open</Link></td>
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
