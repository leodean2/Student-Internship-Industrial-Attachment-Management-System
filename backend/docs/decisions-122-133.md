# Decisions 122–133: Phase 8 Weekly Logs

## Decision #122 — Working assumptions

**Status:** Approved.

**Context:** The original text of #19 and earlier log lifecycle decisions is unavailable.

**Decision:** Phase 8 proceeds with the following working assumptions rather than inferred policy.

---

## Decision #123 — Reporting period arithmetic

**Status:** Working assumption.

**Decision:** Reporting periods are derived, never stored. Period n covers
`S + (n-1)L` through `min(S + nL - 1, E)` in calendar days, using the attachment's snapshotted
`reportingPeriodLengthDays`. The last period may be shorter. A period opens on its start date.
The deadline is period end plus the live `submissionDeadlineOffsetDays`. All date logic uses the
database clock.

---

## Decision #124 — Log lifecycle scope

**Status:** Working assumption.

**Decision:** The student may create, edit and submit logs while the attachment is `ACTIVE` or
`COMPLETION_PENDING`. Review and verification are allowed while `ENDED_EARLY` but not after
`COMPLETED`. `CONFIRMED` attachments have no logs. A period may be submitted from its start date.

---

## Decision #125 — Log states

**Status:** Working assumption.

**Decision:** Log states are `DRAFT`, `SUBMITTED`, `NEEDS_REVISION` and `REVIEWED`. Content is
editable only in `DRAFT` and `NEEDS_REVISION`; `REVIEWED` is final for content. Any other
transition returns conflict.

---

## Decision #126 — Conflict-safe draft creation

**Status:** Working assumption.

**Decision:** First draft creation uses `INSERT ... ON CONFLICT (attachmentId, periodNumber) DO NOTHING`,
then `SELECT ... FOR UPDATE`, then edit in the same transaction. A unique violation is not caught
and continued because it aborts the PostgreSQL transaction.

---

## Decision #127 — Immutable submission versions

**Status:** Working assumption.

**Decision:** A version is created only on submission or resubmission, never for draft edits.
`versionNumber` is the current maximum plus one under the log-row lock. Versions are immutable
through the application.

---

## Decision #128 — University Supervisor review

**Status:** Working assumption.

**Decision:** Only the attachment's assigned University Supervisor may review a log, producing
`REVIEWED` or `NEEDS_REVISION` with a required comment. Admins are read-only. Resubmission from
`NEEDS_REVISION` clears organization verification and `reviewedById` while retaining the revision
comment until the next decision. `REVIEWED` clears the revision comment.

---

## Decision #129 — Organization verification

**Status:** Working assumption.

**Decision:** The attachment's Organization Supervisor may verify a `SUBMITTED` or `REVIEWED`
log once, independently of review. Resubmission clears verification. Organization Supervisors
see only log content and the student's name.

---

## Decision #130 — Derived lateness and missing periods

**Status:** Working assumption.

**Decision:** Lateness and missing periods are derived at read time. A log is late when its first
version's UTC date is after the deadline. Late submissions are allowed. A period is missing when
its deadline has passed and no version exists; a draft does not count.

---

## Decision #131 — Content limits

**Status:** Approved working assumption.

**Decision:** Activities are trimmed and require 20–4000 characters on submission; drafts may be
shorter or empty. `skillsLearned`, `challenges`, and `reflection` are trimmed, permit 0–2000
characters, and store empty values as `NULL`. Limits are service-level.

---

## Decision #132 — Weekly-log database integrity

**Status:** Approved.

**Decision:** `ck_weekly_log_reviewer_required` and `ck_weekly_log_submitted_content` enforce
reviewer and submitted-content invariants. No columns are added. Submission time comes from
`WeeklyLogVersion.savedAt`; review time comes from the audit trail.

---

## Decision #133 — Weekly-log audit events

**Status:** Working assumption.

**Decision:** `WEEKLY_LOG_CREATED`, `WEEKLY_LOG_SUBMITTED`, `WEEKLY_LOG_REVIEWED`,
`WEEKLY_LOG_REVISION_REQUESTED`, and `WEEKLY_LOG_VERIFIED` carry ids, status and version only.
They never carry content, comments or reasons. Draft edits are not audited.

---

## Decision #134 — Supervisor view of submitted versions

**Status:** Approved.

**Decision:** University Supervisors see the latest submitted version's content, never in-progress
edits after a revision request. Logs that have never been submitted are invisible to supervisors:
404 for direct reads and excluded from queue and submitted-period views.

---

## Decision #135 — Revision comments

**Status:** Provisional.

**Decision:** A revision request requires a 10–1000 character comment. The comment is stored on
the weekly-log row and is never included in audit metadata. Approval clears an earlier revision
comment.

---

## Decision #136 — Supervisor student summary

**Status:** Provisional.

**Decision:** University Supervisor log views and queue items include the student's name,
registration number, course and year of study, but no email or phone.

---

## Decision #137 — Awaiting-review queue

**Status:** Approved.

**Decision:** The awaiting-review queue lists `SUBMITTED` logs on attachments assigned to the
supervisor whose attachment status is `ACTIVE`, `COMPLETION_PENDING`, or `ENDED_EARLY`,
ordered oldest first.

---

## Decision #138 — Organization verification

**Status:** Approved.

**Decision:** Only the attachment's assigned Organization Supervisor can read or verify its submitted
weekly logs. Verification is allowed once while the attachment is `ACTIVE`, `COMPLETION_PENDING`,
or `ENDED_EARLY`, and only for `SUBMITTED` or `REVIEWED` logs at the latest submitted version.

---

## Decision #139 — Awaiting-review stable cursor

**Status:** Approved.

**Decision:** The awaiting-review queue uses a composite cursor encoding the queue position
`updatedAt ASC, id ASC`. The cursor stores the original row position, so reviewing a cursor row
does not move the next page boundary or skip pending logs.

---

## Decision #140 — Admin weekly-log reads

**Status:** Approved.

**Decision:** Admins have read-only weekly-log access at `/api/v1/admin/weekly-logs`. `GET /` lists
log summaries, `GET /:attachmentId/periods` derives the attachment's complete period overview, and
`GET /:attachmentId/:periodNumber` returns one log's submitted versions. No weekly-log mutation is
added for Admins.

---

## Decision #141 — Admin draft visibility and pagination

**Status:** Approved.

**Decision:** Admin list and period views show draft existence and state but never draft content.
Draft working copies and unfinished edits after revision remain hidden. Detail views expose all
submitted versions only. The list is filtered by `status` and `attachmentId`, ordered by
`createdAt DESC, id DESC`, and paged with a composite cursor over that stable position.

---

## Decision #142 — Supervision visit access

**Status:** Approved.

**Decision:** Only the attachment's currently assigned University Supervisor may create or read its
supervision visits. Creation is allowed while the attachment is `ACTIVE` or `COMPLETION_PENDING`;
historical visits remain readable after the attachment closes. Students may read visits on their own
attachments. Unrelated or wrong-role authenticated users receive 404.

---

## Decision #143 — Student visit acknowledgement

**Status:** Approved.

**Decision:** A student may acknowledge each visit once and include an optional comment. The
acknowledgement timestamp comes from the database clock. A repeated or concurrent acknowledgement
conflicts; the student cannot edit or clear an acknowledgement.

---

## Decision #144 — Supervision visit immutability

**Status:** Approved.

**Decision:** Visit details cannot be edited or deleted after creation. `visitType` remains optional
free text. Visit summaries, observations, recommendations, and comments are validated at the HTTP
request boundary; audit metadata contains identifiers and actions only, never visit content or comments.

---

## Decision #145 — Industry evaluation workflow

**Status:** Approved.

**Decision:** The assigned Organization Supervisor may save an industry evaluation in `ACTIVE`,
`COMPLETION_PENDING`, or `ENDED_EARLY`. Every save must contain exactly one rating for every active
`INDUSTRY` criterion. Identical saves create no version; changed saves create a complete immutable
snapshot and are audited without rating or comment content.

---

## Decision #146 — Final draft and finalization status gates

**Status:** Approved.

**Decision:** The assigned University Supervisor may keep a private partial final draft while the
attachment is `COMPLETION_PENDING` or `ENDED_EARLY`. Finalization requires every active `FINAL`
criterion and a saved industry evaluation. Finalizing atomically freezes the industry evaluation,
records the final evaluation, and moves `COMPLETION_PENDING` to `COMPLETED`; `ENDED_EARLY` retains
its status.

---

## Decision #147 — Final score and outcome-only early completion

**Status:** Approved.

**Decision:** The final score is `sum(rating * weight) / 100`, using final-ratings weights only,
rounded half-up to two decimal places. The University Supervisor chooses `SATISFACTORY`,
`UNSATISFACTORY`, or `INCOMPLETE`; no pass mark is imposed. Finalization on `ENDED_EARLY` records
the chosen outcome without changing status. Audit metadata excludes scores, ratings, and comments.

---

## Decision #148 — Reopening finalized evaluations

**Status:** Approved.

**Decision:** Only an Admin may reopen a finalized evaluation and must supply a reason of 10–1000
characters. Reopen supersedes the old result and creates an empty draft for the assigned University
Supervisor. Reopening `COMPLETED` returns it to `COMPLETION_PENDING`; `ENDED_EARLY` remains
`ENDED_EARLY`; both clear the attachment outcome. The industry evaluation remains locked, students
see no current result during reopen, and the reason is recorded in audit metadata.

---

## Decision #149 — Referenced criterion immutability

**Status:** Approved.

**Decision:** Phase 5 protection prevents both deletion and name/weight edits for a criterion that
has any industry or final rating. Referencing rows are detected transactionally, and a replacement
must use a new criterion code instead.
