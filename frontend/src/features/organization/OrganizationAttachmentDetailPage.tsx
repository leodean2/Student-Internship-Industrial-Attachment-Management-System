import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { messageFor } from "../../lib/errors";
import { formatDate } from "../../lib/format";
import { StatusBadge } from "../../components/StatusBadge";
import { statusBadge } from "../shared/status";

interface OrgLogItem {
  attachmentId: string;
  periodNumber: number;
  status: string;
  versionNumber: number;
  orgVerifiedAt: string | null;
  period: { startDate: string; endDate: string };
  studentName: string;
}

interface OrganizationAttachment {
  id: string;
  status: string;
  startDate: string;
  endDate: string;
  organizationName: string;
  student: { name: string; registrationNumber: string | null; course: string | null };
  universitySupervisorName: string | null;
  organizationSupervisorName: string;
}

export function OrganizationAttachmentDetailPage() {
  const { id = "" } = useParams();
  const attachment = useQuery({
    queryKey: ["organization", "attachment", id],
    queryFn: () => api<OrganizationAttachment>("GET", `/api/v1/organization-supervisor/attachments/${id}`),
  });
  const logs = useQuery({
    queryKey: ["organization", "weekly-log-list", id],
    queryFn: () => api<{ items: OrgLogItem[] }>(
      "GET",
      `/api/v1/organization-supervisor/weekly-logs/${id}`,
    ),
  });
  if (attachment.isPending || logs.isPending) return <p role="status">Loading…</p>;
  if (attachment.isError) return <p role="alert">{messageFor(attachment.error)}</p>;
  if (logs.isError) return <p role="alert">{messageFor(logs.error)}</p>;
  const data = attachment.data;
  return (
    <section>
      <p><Link to="/app/organization/attachments">Back to attachments</Link></p>
      <h1>{data.student.name} <StatusBadge {...statusBadge(data.status)} /></h1>
      <dl className="pairs card">
        <div><dt>Organization</dt><dd>{data.organizationName}</dd></div>
        <div><dt>Registration</dt><dd>{data.student.registrationNumber ?? "—"}</dd></div>
        <div><dt>Dates</dt><dd>{formatDate(data.startDate)} to {formatDate(data.endDate)}</dd></div>
        <div><dt>University Supervisor</dt><dd>{data.universitySupervisorName ?? "Not assigned"}</dd></div>
      </dl>
      <h2>Submitted logs</h2>
      {logs.data.items.length === 0 && <p className="muted">No submitted logs.</p>}
      {logs.data.items.length > 0 && (
        <table className="table">
          <thead><tr><th>Period</th><th>Status</th><th>Verified</th><th /></tr></thead>
          <tbody>{logs.data.items.map((item) => (
            <tr key={item.periodNumber}>
              <td>Period {item.periodNumber}</td>
              <td>{item.status}</td>
              <td>{item.orgVerifiedAt ? "Yes" : "No"}</td>
              <td>
                <Link to={`/app/organization/log-verification/${id}/${item.periodNumber}`}>Open</Link>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}
