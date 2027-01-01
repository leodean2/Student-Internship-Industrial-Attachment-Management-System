import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";
import type { PeriodsOverview } from "../weekly-log/periods";
import { WeeklyLogPeriodsTable } from "../weekly-log/WeeklyLogPeriodsTable";
import type { StudentAttachmentDto } from "./AttachmentsPage";

export function AttachmentDetailPage() {
  const { id = "" } = useParams();
  const attachment = useQuery({
    queryKey: ["student", "attachment", id],
    queryFn: () => api<StudentAttachmentDto>("GET", `/api/v1/attachments/${id}`),
  });
  const periods = useQuery({
    queryKey: ["student", "weekly-log-periods", id],
    queryFn: () => api<PeriodsOverview>("GET", `/api/v1/weekly-logs/${id}/periods`),
    enabled: attachment.isSuccess,
  });

  if (attachment.isPending) return <p role="status">Loading…</p>;
  if (attachment.isError) return <p role="alert">{messageFor(attachment.error)}</p>;
  const data = attachment.data;
  const writable = ["ACTIVE", "COMPLETION_PENDING"].includes(data.status);

  return (
    <section>
      <p><Link to="/app/student/attachments">Back to all attachments</Link></p>
      <h1>{data.organization.name} <StatusBadge {...statusBadge(data.status)} /></h1>
      <dl className="pairs card">
        <div><dt>Dates</dt><dd>{formatDate(data.startDate)} to {formatDate(data.endDate)}</dd></div>
        <div><dt>Organization Supervisor</dt><dd>{data.organizationSupervisorName}</dd></div>
        <div><dt>University Supervisor</dt><dd>{data.universitySupervisorName ?? "Not assigned"}</dd></div>
      </dl>
      {periods.isPending && <p role="status">Loading periods…</p>}
      {periods.isError && <p role="alert">{messageFor(periods.error)}</p>}
      {periods.isSuccess && (
        <WeeklyLogPeriodsTable
          attachmentId={id}
          periods={periods.data.periods}
          basePath="/app/student/attachments"
          openLabel="Edit log"
          linkFor={(attachmentId, period) => `/app/student/attachments/${attachmentId}/logs/${period.periodNumber}`}
          canOpen={(period) => writable && period.state !== "NOT_STARTED"}
        />
      )}
    </section>
  );
}
