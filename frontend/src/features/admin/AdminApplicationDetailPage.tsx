import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { ReasonForm } from "../../components/ReasonForm";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate, pickName } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";
import { adminActionsFor, type AdminApplicationDto } from "./applications";

type Pending = "reject" | "cancel" | null;

export function AdminApplicationDetailPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const key = ["admin", "application", id];
  const [pending, setPending] = useState<Pending>(null);
  const application = useQuery({
    queryKey: key,
    queryFn: () => api<AdminApplicationDto>("GET", `/api/v1/admin/applications/${id}`),
  });
  const act = useMutation({
    mutationFn: (request: { action: "approve" | "reject" | "cancel"; reason?: string }) =>
      api<AdminApplicationDto>("POST", `/api/v1/admin/applications/${id}/${request.action}`, {
        body: request.reason === undefined ? {} : { reason: request.reason },
      }),
    onSuccess: (updated) => {
      client.setQueryData(key, updated);
      setPending(null);
      void client.invalidateQueries({ queryKey: ["admin", "applications"] });
      void client.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });
  if (application.isPending) return <p role="status">Loading…</p>;
  if (application.isError) return <p role="alert">{messageFor(application.error)}</p>;
  const data = application.data;
  const allowed = adminActionsFor(data.status);
  const reason = data.rejectionReason ?? data.declineReason ?? data.cancellationReason ?? null;
  return (
    <section>
      <p><Link to="/app/admin/applications">Back to all applications</Link></p>
      <h1>Application <StatusBadge {...statusBadge(data.status)} /></h1>
      <dl className="pairs card">
        <div><dt>Student</dt><dd>{pickName(data.student)}</dd></div>
        <div><dt>Organization</dt><dd>{pickName(data.organization)}</dd></div>
        <div><dt>Created</dt><dd>{formatDate(data.createdAt)}</dd></div>
        <div><dt>Updated</dt><dd>{formatDate(data.updatedAt)}</dd></div>
        {reason && <div><dt>Reason</dt><dd>{reason}</dd></div>}
        {data.attachmentId && <div><dt>Attachment</dt><dd><Link to={`/app/admin/attachments/${data.attachmentId}`}>Open</Link></dd></div>}
      </dl>
      {act.isError && <p role="alert" className="alert">{messageFor(act.error)}</p>}
      {pending === null && (
        <div className="actions">
          {allowed.review && (
            <>
              <button type="button" disabled={act.isPending} onClick={() => act.mutate({ action: "approve" })}>Approve</button>
              <button type="button" className="danger" onClick={() => setPending("reject")}>Reject</button>
            </>
          )}
          {allowed.cancel && <button type="button" className="danger" onClick={() => setPending("cancel")}>Cancel application</button>}
        </div>
      )}
      {pending !== null && (
        <ReasonForm
          label={pending === "reject" ? "Reason for rejecting" : "Reason for cancelling"}
          confirmLabel={pending === "reject" ? "Reject application" : "Cancel application"}
          pending={act.isPending}
          onConfirm={(text) => act.mutate({ action: pending, reason: text })}
          onBack={() => setPending(null)}
        />
      )}
    </section>
  );
}
