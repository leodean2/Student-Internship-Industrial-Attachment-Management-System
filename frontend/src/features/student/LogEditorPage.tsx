import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../../api/http";
import { Field } from "../../components/Field";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";

interface LogDetail {
  attachmentId: string;
  periodNumber: number;
  status: string;
  activities: string;
  skillsLearned: string | null;
  challenges: string | null;
  reflection: string | null;
  revisionComment: string | null;
  orgVerifiedAt: string | null;
  period: { startDate: string; endDate: string; deadline: string };
  versionCount: number;
  late: boolean;
  versions: { versionNumber: number; savedAt: string }[];
}

export function LogEditorPage() {
  const { id = "", period = "" } = useParams();
  const periodNumber = Number(period);
  const client = useQueryClient();
  const [activities, setActivities] = useState("");
  const [skillsLearned, setSkillsLearned] = useState("");
  const [challenges, setChallenges] = useState("");
  const [reflection, setReflection] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const log = useQuery({
    queryKey: ["student", "weekly-log", id, periodNumber],
    queryFn: () => api<LogDetail>("GET", `/api/v1/weekly-logs/${id}/${periodNumber}`),
    retry: (failureCount, error) => !(error instanceof ApiError && error.status === 404) && failureCount < 2,
  });

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!log.data) return;
    setActivities(log.data.activities ?? "");
    setSkillsLearned(log.data.skillsLearned ?? "");
    setChallenges(log.data.challenges ?? "");
    setReflection(log.data.reflection ?? "");
  }, [log.data]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const save = useMutation({
    mutationFn: () => api<LogDetail>("PUT", `/api/v1/weekly-logs/${id}/${periodNumber}`, {
      body: {
        activities,
        skillsLearned: skillsLearned.trim() ? skillsLearned : null,
        challenges: challenges.trim() ? challenges : null,
        reflection: reflection.trim() ? reflection : null,
      },
    }),
    onSuccess: (updated) => {
      client.setQueryData(["student", "weekly-log", id, periodNumber], updated);
      void client.invalidateQueries({ queryKey: ["student", "weekly-log-periods", id] });
      setLocalError(null);
    },
  });
  const submit = useMutation({
    mutationFn: () => api<LogDetail>("POST", `/api/v1/weekly-logs/${id}/${periodNumber}/submit`, { body: {} }),
    onSuccess: (updated) => {
      client.setQueryData(["student", "weekly-log", id, periodNumber], updated);
      void client.invalidateQueries({ queryKey: ["student", "weekly-log-periods", id] });
    },
  });

  function saveLog(event: FormEvent) {
    event.preventDefault();
    setLocalError(null);
    if (activities.trim().length > 4000) {
      setLocalError("Activities must be at most 4000 characters.");
      return;
    }
    save.mutate();
  }

  if (log.isPending) return <p role="status">Loading log…</p>;
  const missing = log.isError && log.error instanceof ApiError && log.error.status === 404;
  if (log.isError && !missing) return <p role="alert">{messageFor(log.error)}</p>;
  const data = log.data;
  const writable = !data || ["DRAFT", "NEEDS_REVISION"].includes(data.status);
  const canSubmit = writable && activities.trim().length >= 20;

  return (
    <section>
      <p><Link to={`/app/student/attachments/${id}`}>Back to attachment</Link></p>
      <h1>Weekly log — Period {periodNumber}</h1>
      {data && (
        <div className="actions">
          <StatusBadge {...statusBadge(data.status)} />
          <span className="muted">Deadline: {formatDate(data.period.deadline)}{data.late ? " (late)" : ""}</span>
        </div>
      )}
      {data?.revisionComment && (
        <p className="alert">Revision requested: {data.revisionComment}</p>
      )}
      {(save.isError || submit.isError) && (
        <p role="alert" className="alert">{messageFor(save.error ?? submit.error)}</p>
      )}
      {localError && <p role="alert" className="alert">{localError}</p>}
      {missing && <p className="muted">No log has been written for this period yet.</p>}
      <form className="card log-editor" onSubmit={saveLog}>
        <Field id="activities" label="Activities">
          <textarea id="activities" rows={8} maxLength={4000} value={activities}
            onChange={(event) => setActivities(event.target.value)} disabled={!writable} />
        </Field>
        <Field id="skillsLearned" label="Skills learned">
          <textarea id="skillsLearned" rows={4} maxLength={2000} value={skillsLearned}
            onChange={(event) => setSkillsLearned(event.target.value)} disabled={!writable} />
        </Field>
        <Field id="challenges" label="Challenges">
          <textarea id="challenges" rows={4} maxLength={2000} value={challenges}
            onChange={(event) => setChallenges(event.target.value)} disabled={!writable} />
        </Field>
        <Field id="reflection" label="Reflection">
          <textarea id="reflection" rows={4} maxLength={2000} value={reflection}
            onChange={(event) => setReflection(event.target.value)} disabled={!writable} />
        </Field>
        {writable && (
          <div className="actions">
            <button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save draft"}</button>
            <button type="button" disabled={!canSubmit || submit.isPending}
              onClick={() => submit.mutate()}>
              {submit.isPending ? "Submitting…" : "Submit"}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
