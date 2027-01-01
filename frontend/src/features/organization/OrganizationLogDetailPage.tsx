import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";

interface OrgLogDetail {
  attachmentId: string;
  periodNumber: number;
  status: string;
  versionNumber: number;
  activities: string;
  skillsLearned: string | null;
  challenges: string | null;
  reflection: string | null;
  orgVerifiedAt: string | null;
  period: { startDate: string; endDate: string };
  studentName: string;
}

export function OrganizationLogDetailPage() {
  const { id = "", period = "" } = useParams();
  const periodNumber = Number(period);
  const client = useQueryClient();
  const key = ["organization", "weekly-log", id, periodNumber];
  const log = useQuery({
    queryKey: key,
    queryFn: () => api<OrgLogDetail>(
      "GET",
      `/api/v1/organization-supervisor/weekly-logs/${id}/${periodNumber}`,
    ),
  });
  const verify = useMutation({
    mutationFn: (versionNumber: number) => api<OrgLogDetail>(
      "POST",
      `/api/v1/organization-supervisor/weekly-logs/${id}/${periodNumber}/verify`,
      { body: { versionNumber } },
    ),
    onSuccess: (updated) => {
      client.setQueryData(key, updated);
      void client.invalidateQueries({ queryKey: ["dashboard", "organization"] });
    },
  });
  if (log.isPending) return <p role="status">Loading log…</p>;
  if (log.isError) return <p role="alert">{messageFor(log.error)}</p>;
  const data = log.data;
  const canVerify = !data.orgVerifiedAt && ["SUBMITTED", "REVIEWED"].includes(data.status);

  return (
    <section>
      <p><Link to="/app/organization/log-verification">Back to verification queue</Link></p>
      <h1>{data.studentName} — Period {data.periodNumber}</h1>
      <dl className="pairs card">
        <div><dt>Period</dt><dd>{formatDate(data.period.startDate)} to {formatDate(data.period.endDate)}</dd></div>
        <div><dt>Status</dt><dd><StatusBadge {...statusBadge(data.status)} /></dd></div>
        <div><dt>Verified</dt><dd>{data.orgVerifiedAt ? formatDate(data.orgVerifiedAt) : "Not verified"}</dd></div>
      </dl>
      <article className="card log-content">
        <h2>Activities</h2><p>{data.activities}</p>
        <h2>Skills learned</h2><p>{data.skillsLearned ?? "—"}</p>
        <h2>Challenges</h2><p>{data.challenges ?? "—"}</p>
        <h2>Reflection</h2><p>{data.reflection ?? "—"}</p>
      </article>
      {verify.isError && <p role="alert" className="alert">{messageFor(verify.error)}</p>}
      {canVerify && (
        <button type="button" disabled={verify.isPending}
          onClick={() => verify.mutate(data.versionNumber)}>
          {verify.isPending ? "Verifying…" : "Verify log"}
        </button>
      )}
    </section>
  );
}
