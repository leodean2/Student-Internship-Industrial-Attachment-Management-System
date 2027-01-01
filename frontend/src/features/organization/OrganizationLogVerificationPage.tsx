import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../../api/http";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";

interface UnverifiedLog {
  logId: string;
  attachmentId: string;
  periodNumber: number;
  status: string;
  updatedAt: string;
  organizationName: string;
  student: { name: string };
}

export function OrganizationLogVerificationPage() {
  const dashboard = useQuery({
    queryKey: ["dashboard", "organization"],
    queryFn: () => api<Record<string, unknown>>("GET", "/api/v1/dashboards/organization"),
  });
  if (dashboard.isPending) return <p role="status">Loading…</p>;
  if (dashboard.isError) return <p role="alert">{messageFor(dashboard.error)}</p>;
  const submitted = dashboard.data.submittedLogsNotVerified as
    | { count: number; items: UnverifiedLog[] }
    | undefined;
  const items = submitted?.items ?? [];

  return (
    <section>
      <h1>Weekly log verification</h1>
      {items.length === 0 && <p className="muted">No submitted logs require verification.</p>}
      {items.length > 0 && (
        <table className="table">
          <thead><tr><th>Student</th><th>Period</th><th>Status</th><th>Updated</th><th /></tr></thead>
          <tbody>{items.map((item) => (
            <tr key={item.logId}>
              <td>{item.student.name}</td>
              <td>Period {item.periodNumber}</td>
              <td>{item.status}</td>
              <td>{formatDate(item.updatedAt)}</td>
              <td>
                <Link to={`/app/organization/log-verification/${item.attachmentId}/${item.periodNumber}`}>Verify</Link>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}
