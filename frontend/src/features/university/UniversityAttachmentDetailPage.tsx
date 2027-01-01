import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { messageFor } from "../../lib/errors";
import { formatDate } from "../../lib/format";
import { WeeklyLogPeriodsTable } from "../weekly-log/WeeklyLogPeriodsTable";
import type { PeriodsOverview } from "../weekly-log/periods";

interface UniversityAttachmentDetail {
  id: string;
  status: string;
  startDate: string;
  endDate: string;
  student: { name: string; registrationNumber: string | null; course: string | null; yearOfStudy: number | null };
  organizationName: string;
  universitySupervisorName: string | null;
  organizationSupervisorName: string;
}

export function UniversityAttachmentDetailPage() {
  const { id = "" } = useParams();
  const periods = useQuery({
    queryKey: ["university", "weekly-log-periods", id],
    queryFn: () => api<PeriodsOverview>("GET", `/api/v1/university/weekly-logs/${id}/periods`),
  });
  const attachment = useQuery({
    queryKey: ["university", "attachment", id],
    queryFn: () => api<UniversityAttachmentDetail>("GET", `/api/v1/university/attachments/${id}`),
  });
  if (periods.isPending || attachment.isPending) return <p role="status">Loading…</p>;
  if (attachment.isError) return <p role="alert">{messageFor(attachment.error)}</p>;
  if (periods.isError) return <p role="alert">{messageFor(periods.error)}</p>;
  const data = attachment.data;
  return (
    <section>
      <p><Link to="/app/university/attachments">Back to attachments</Link></p>
      <h1>Attachment log periods</h1>
      <dl className="pairs card">
        <div><dt>Student</dt><dd>{data.student.name}</dd></div>
        <div><dt>Registration</dt><dd>{data.student.registrationNumber ?? "—"}</dd></div>
        <div><dt>Organization</dt><dd>{data.organizationName}</dd></div>
        <div><dt>Organization Supervisor</dt><dd>{data.organizationSupervisorName}</dd></div>
        <div><dt>Status</dt><dd>{data.status}</dd></div>
        <div><dt>Dates</dt><dd>{formatDate(data.startDate)} to {formatDate(data.endDate)}</dd></div>
      </dl>
      <WeeklyLogPeriodsTable
        attachmentId={id}
        periods={periods.data.periods}
        basePath="/app/university/log-review"
        canOpen={(period) => period.versionCount > 0}
        openLabel="Review"
      />
    </section>
  );
}
