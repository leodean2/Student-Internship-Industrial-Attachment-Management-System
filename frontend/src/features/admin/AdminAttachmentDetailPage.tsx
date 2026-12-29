import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { Field } from "../../components/Field";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate, humanize, pickName } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";
import type { AdminAttachmentDto } from "./AdminAttachmentsPage";

interface SupervisorOption { id: string; name: string; staffId: string | null }
const TERMINAL = ["COMPLETED", "ENDED_EARLY"];

export function AdminAttachmentDetailPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const key = ["admin", "attachment", id];
  const [search, setSearch] = useState("");
  const [submittedSearch, setSubmittedSearch] = useState("");
  const [supervisorId, setSupervisorId] = useState("");
  const attachment = useQuery({
    queryKey: key,
    queryFn: () => api<AdminAttachmentDto>("GET", `/api/v1/admin/attachments/${id}`),
  });
  const supervisors = useQuery({
    queryKey: ["lookups", "university-supervisors", submittedSearch],
    queryFn: () => api<{ items: SupervisorOption[] }>("GET", "/api/v1/lookups/university-supervisors", {
      query: { search: submittedSearch || undefined, limit: 50 },
    }),
    enabled: attachment.isSuccess && !TERMINAL.includes(attachment.data.status),
  });
  const assign = useMutation({
    mutationFn: () => api<AdminAttachmentDto>("PUT", `/api/v1/admin/attachments/${id}/university-supervisor`, {
      body: { universitySupervisorId: supervisorId },
    }),
    onSuccess: (updated) => {
      client.setQueryData(key, updated);
      setSupervisorId("");
      void client.invalidateQueries({ queryKey: ["admin", "attachments"] });
      void client.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });
  if (attachment.isPending) return <p role="status">Loading…</p>;
  if (attachment.isError) return <p role="alert">{messageFor(attachment.error)}</p>;
  const data = attachment.data;
  const canAssign = !TERMINAL.includes(data.status);
  return (
    <section>
      <p><Link to="/app/admin/attachments">Back to all attachments</Link></p>
      <h1>Attachment <StatusBadge {...statusBadge(data.status)} /></h1>
      <dl className="pairs card">
        <div><dt>Student</dt><dd>{pickName(data.student)}</dd></div>
        <div><dt>Organization</dt><dd>{pickName(data.organization)}</dd></div>
        <div><dt>Organization Supervisor</dt><dd>{pickName(data.organizationSupervisor)}</dd></div>
        <div><dt>University Supervisor</dt><dd>{pickName(data.universitySupervisor)}</dd></div>
        <div><dt>Dates</dt><dd>{formatDate(data.startDate)} to {formatDate(data.endDate)}</dd></div>
        {data.outcome && <div><dt>Outcome</dt><dd>{humanize(data.outcome)}</dd></div>}
      </dl>
      {canAssign && (
        <form className="form-narrow" onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (supervisorId) assign.mutate();
        }}>
          <h2>Assign a University Supervisor</h2>
          <Field id="supervisor-search" label="Find a supervisor">
            <input id="supervisor-search" value={search} onChange={(event) => setSearch(event.target.value)} />
          </Field>
          <button type="button" onClick={() => setSubmittedSearch(search.trim())}>Search</button>
          <Field id="supervisor" label="Supervisor">
            <select id="supervisor" value={supervisorId} onChange={(event) => setSupervisorId(event.target.value)}>
              <option value="">Choose a supervisor</option>
              {supervisors.data?.items.map((item) => (
                <option key={item.id} value={item.id}>{item.name}{item.staffId ? ` (${item.staffId})` : ""}</option>
              ))}
            </select>
          </Field>
          {assign.isError && <p role="alert" className="alert">{messageFor(assign.error)}</p>}
          <button type="submit" disabled={!supervisorId || assign.isPending}>
            {assign.isPending ? "Assigning…" : "Assign supervisor"}
          </button>
        </form>
      )}
    </section>
  );
}
