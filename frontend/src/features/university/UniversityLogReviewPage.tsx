import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../../api/http";
import { Field } from "../../components/Field";
import { StatusBadge } from "../../components/StatusBadge";
import { formatDate } from "../../lib/format";
import { messageFor } from "../../lib/errors";
import { statusBadge } from "../shared/status";

interface ReviewDetail {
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
  student: { name: string; registrationNumber: string | null; course: string | null; yearOfStudy: number | null };
  organizationName: string;
  versions: { versionNumber: number; savedAt: string; activities: string }[];
}

export function UniversityLogReviewPage() {
  const { id = "", period = "" } = useParams();
  const periodNumber = Number(period);
  const client = useQueryClient();
  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const log = useQuery({
    queryKey: ["university", "weekly-log", id, periodNumber],
    queryFn: () => api<ReviewDetail>("GET", `/api/v1/university/weekly-logs/${id}/${periodNumber}`),
  });
  const review = useMutation({
    mutationFn: (decision: "REVIEWED" | "NEEDS_REVISION") =>
      api<ReviewDetail>("POST", `/api/v1/university/weekly-logs/${id}/${periodNumber}/review`, {
        body: decision === "REVIEWED" ? { decision } : { decision, comment: comment.trim() },
      }),
    onSuccess: (updated) => {
      client.setQueryData(["university", "weekly-log", id, periodNumber], updated);
      setCommentError(null);
      void client.invalidateQueries({ queryKey: ["university", "weekly-log-queue"] });
      void client.invalidateQueries({ queryKey: ["dashboard", "university"] });
    },
  });

  function requestRevision(event: FormEvent) {
    event.preventDefault();
    if (comment.trim().length < 10) {
      setCommentError("Comment must be at least 10 characters.");
      return;
    }
    review.mutate("NEEDS_REVISION");
  }

  if (log.isPending) return <p role="status">Loading log…</p>;
  if (log.isError) return <p role="alert">{messageFor(log.error)}</p>;
  const data = log.data;
  const submitted = data.status === "SUBMITTED";
  return (
    <section>
      <p><Link to="/app/university/logs">Back to review queue</Link></p>
      <h1>{data.student.name} — Period {data.periodNumber}</h1>
      <dl className="pairs card">
        <div><dt>Registration</dt><dd>{data.student.registrationNumber ?? "—"}</dd></div>
        <div><dt>Organization</dt><dd>{data.organizationName}</dd></div>
        <div><dt>Period</dt><dd>{formatDate(data.period.startDate)} to {formatDate(data.period.endDate)}</dd></div>
        <div><dt>Status</dt><dd><StatusBadge {...statusBadge(data.status)} /></dd></div>
        <div><dt>Deadline</dt><dd>{formatDate(data.period.deadline)}{data.late ? " (late)" : ""}</dd></div>
      </dl>
      <article className="card log-content">
        <h2>Activities</h2><p>{data.activities}</p>
        <h2>Skills learned</h2><p>{data.skillsLearned ?? "—"}</p>
        <h2>Challenges</h2><p>{data.challenges ?? "—"}</p>
        <h2>Reflection</h2><p>{data.reflection ?? "—"}</p>
      </article>
      {data.revisionComment && <p className="alert">Revision comment: {data.revisionComment}</p>}
      {review.isError && <p role="alert" className="alert">{messageFor(review.error)}</p>}
      {commentError && <p role="alert" className="alert">{commentError}</p>}
      {submitted && (
        <div className="actions">
          <button type="button" disabled={review.isPending} onClick={() => review.mutate("REVIEWED")}>Mark reviewed</button>
          <form className="form-narrow" onSubmit={requestRevision}>
            <Field id="revision-comment" label="Revision comment">
              <textarea id="revision-comment" rows={5} maxLength={1000} value={comment}
                onChange={(event) => setComment(event.target.value)} />
            </Field>
            <button type="submit" className="danger" disabled={review.isPending}>Request revision</button>
          </form>
        </div>
      )}
    </section>
  );
}
