import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { Field } from "../../components/Field";
import { ReasonForm } from "../../components/ReasonForm";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";
import { acceptDateIssue, orgActionsFor, type OrgApplicationDto } from "./applications";

type Mode = "idle" | "accept" | "decline";

export function OrgApplicationDetailPage() {
  const { id = "" } = useParams();
  const client = useQueryClient();
  const key = ["org", "application", id];
  const [mode, setMode] = useState<Mode>("idle");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [dateError, setDateError] = useState<string | null>(null);
  const application = useQuery({
    queryKey: key,
    queryFn: () => api<OrgApplicationDto>("GET", `/api/v1/organization/applications/${id}`),
  });
  const act = useMutation({
    mutationFn: (request: { action: "claim" | "accept" | "decline"; body: unknown }) =>
      api<OrgApplicationDto>("POST", `/api/v1/organization/applications/${id}/${request.action}`, {
        body: request.body,
      }),
    onSuccess: (updated) => {
      client.setQueryData(key, updated);
      setMode("idle");
      void client.invalidateQueries({ queryKey: ["org", "applications"] });
      void client.invalidateQueries({ queryKey: ["dashboard"] });
    },
  });
  if (application.isPending) return <p role="status">Loading…</p>;
  if (application.isError) return <p role="alert">{messageFor(application.error)}</p>;
  const data = application.data;
  const allowed = orgActionsFor(data.status, data.claimedByMe);
  function submitAccept(event: FormEvent) {
    event.preventDefault();
    const issue = acceptDateIssue(startDate, endDate);
    setDateError(issue);
    if (!issue) act.mutate({ action: "accept", body: { startDate, endDate } });
  }
  return (
    <section>
      <p><Link to="/app/organization/applications">Back to all applications</Link></p>
      <h1>{data.student.name} <StatusBadge {...statusBadge(data.status)} /></h1>
      <dl className="pairs card">
        <div><dt>University</dt><dd>{data.student.university ?? "—"}</dd></div>
        <div><dt>Course</dt><dd>{data.student.course ?? "—"}</dd></div>
        <div><dt>Year of study</dt><dd>{data.student.yearOfStudy ?? "—"}</dd></div>
        <div><dt>Created</dt><dd>{formatDate(data.createdAt)}</dd></div>
        {data.claimedAt && <div><dt>Claimed</dt><dd>{formatDate(data.claimedAt)}</dd></div>}
        {data.declineReason && <div><dt>Decline reason</dt><dd>{data.declineReason}</dd></div>}
      </dl>
      {act.isError && <p role="alert" className="alert">{messageFor(act.error)}</p>}
      {mode === "idle" && (
        <div className="actions">
          {allowed.claim && (
            <button type="button" disabled={act.isPending} onClick={() => act.mutate({ action: "claim", body: {} })}>
              Claim this application
            </button>
          )}
          {allowed.decide && (
            <>
              <button type="button" onClick={() => setMode("accept")}>Accept and set dates</button>
              <button type="button" className="danger" onClick={() => setMode("decline")}>Decline</button>
            </>
          )}
        </div>
      )}
      {mode === "accept" && (
        <form className="card form-narrow" onSubmit={submitAccept}>
          <Field id="startDate" label="Start date" error={dateError ?? undefined}>
            <input id="startDate" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
          </Field>
          <Field id="endDate" label="End date">
            <input id="endDate" type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
          </Field>
          <div className="actions">
            <button type="submit" disabled={act.isPending}>Accept application</button>
            <button type="button" onClick={() => setMode("idle")}>Back</button>
          </div>
        </form>
      )}
      {mode === "decline" && (
        <ReasonForm
          label="Reason for declining"
          confirmLabel="Decline application"
          pending={act.isPending}
          onConfirm={(reason) => act.mutate({ action: "decline", body: { reason } })}
          onBack={() => setMode("idle")}
        />
      )}
    </section>
  );
}
