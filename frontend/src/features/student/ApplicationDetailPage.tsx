import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { Field } from "../../components/Field";
import { StatusBadge } from "../../components/StatusBadge";
import { messageFor } from "../../lib/errors";
import { APPLICATION_LABEL, actionsFor, type ApplicationDto } from "./applications";

export function ApplicationDetailPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const key = ["student", "application", id];
  const [organizationId, setOrganizationId] = useState("");
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [reason, setReason] = useState("");
  const application = useQuery({
    queryKey: key,
    queryFn: () => api<ApplicationDto>("GET", `/api/v1/applications/${id}`),
  });
  const organizations = useQuery({
    queryKey: ["lookups", "organizations"],
    queryFn: () => api<{ items: { id: string; name: string }[] }>("GET", "/api/v1/lookups/organizations"),
    enabled: application.data?.status === "DRAFT",
  });
  const act = useMutation({
    mutationFn: (request: { method: "POST" | "PATCH"; path: string; body: unknown }) =>
      api<ApplicationDto>(request.method, `/api/v1/applications/${id}${request.path}`, { body: request.body }),
    onSuccess: (updated) => {
      client.setQueryData(key, updated);
      setConfirmingCancel(false);
      void client.invalidateQueries({ queryKey: ["student", "applications"] });
      void client.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });

  if (application.isPending) return <p role="status">Loading…</p>;
  if (application.isError) return <p role="alert">{messageFor(application.error)}</p>;
  const data = application.data;
  const allowed = actionsFor(data.status);
  const closing = data.rejectionReason ?? data.declineReason ?? null;

  return (
    <section>
      <p><Link to="/app/student/applications">Back to all applications</Link></p>
      <h1>{data.organization?.name ?? "Application"} <StatusBadge {...APPLICATION_LABEL[data.status]} /></h1>
      <dl className="pairs card">
        <div><dt>Created</dt><dd>{new Date(data.createdAt).toLocaleString()}</dd></div>
        <div><dt>Last updated</dt><dd>{new Date(data.updatedAt).toLocaleString()}</dd></div>
        {closing && <div><dt>Reason given</dt><dd>{closing}</dd></div>}
      </dl>
      {act.isError && <p role="alert" className="alert">{messageFor(act.error)}</p>}
      <div className="actions">
        {allowed.acknowledge && (
          <button type="button" disabled={act.isPending} onClick={() => act.mutate({ method: "POST", path: "/acknowledge", body: {} })}>
            Acknowledge application
          </button>
        )}
        {allowed.submit && (
          <button type="button" disabled={act.isPending} onClick={() => act.mutate({ method: "POST", path: "/submit", body: {} })}>
            Submit for review
          </button>
        )}
      </div>
      {allowed.edit && organizations.data && (
        <form className="form-narrow" onSubmit={(event) => {
          event.preventDefault();
          if (organizationId) act.mutate({ method: "PATCH", path: "", body: { organizationId } });
        }}>
          <Field id="organization" label="Change organization">
            <select id="organization" value={organizationId} onChange={(event) => setOrganizationId(event.target.value)}>
              <option value="">Choose an organization</option>
              {organizations.data.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <button type="submit" disabled={!organizationId || act.isPending}>Save organization</button>
        </form>
      )}
      {allowed.cancel && !confirmingCancel && (
        <p><button type="button" className="danger" onClick={() => setConfirmingCancel(true)}>Cancel application</button></p>
      )}
      {allowed.cancel && confirmingCancel && (
        <div className="card form-narrow">
          <Field id="reason" label="Reason (optional)">
            <textarea id="reason" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
          <button type="button" className="danger" disabled={act.isPending}
            onClick={() => act.mutate({ method: "POST", path: "/cancel", body: reason.trim() ? { reason: reason.trim() } : {} })}>
            Confirm cancellation
          </button>{" "}
          <button type="button" onClick={() => setConfirmingCancel(false)}>Keep application</button>
        </div>
      )}
    </section>
  );
}
