import { useCursorList } from "../../hooks/useCursorList";
import { Link } from "react-router-dom";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";

export interface AwaitingReviewDto {
  logId: string;
  queuedAt: string;
  attachmentId: string;
  periodNumber: number;
  status: string;
  versionCount: number;
  late: boolean;
  lastSubmittedAt: string | null;
  period: { startDate: string; endDate: string; deadline: string } | null;
  student: { name: string; registrationNumber: string | null; course: string | null; yearOfStudy: number | null };
  organizationName: string;
}

export function UniversityLogQueuePage() {
  const list = useCursorList<AwaitingReviewDto>(
    ["university", "weekly-log-queue"],
    "/api/v1/university/weekly-logs/awaiting-review",
  );
  return (
    <section>
      <h1>Weekly log review queue</h1>
      {list.isPending && <p role="status">Loading…</p>}
      {list.isError && <p role="alert">{messageFor(list.error)}</p>}
      {list.isSuccess && list.items.length === 0 && <p className="muted">No logs are awaiting review.</p>}
      {list.items.length > 0 && (
        <table className="table">
          <thead><tr><th>Student</th><th>Organization</th><th>Period</th><th>Status</th><th>Submitted</th><th /></tr></thead>
          <tbody>{list.items.map((item) => (
            <tr key={item.logId}>
              <td>{item.student.name}</td>
              <td>{item.organizationName}</td>
              <td>Period {item.periodNumber}{item.late ? " (late)" : ""}</td>
              <td><StatusBadge {...statusBadge(item.status)} /></td>
              <td>{formatDate(item.lastSubmittedAt)}</td>
              <td><Link to={`/app/university/log-review/${item.attachmentId}/${item.periodNumber}`}>Review</Link></td>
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
