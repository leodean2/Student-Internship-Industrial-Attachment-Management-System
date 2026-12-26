# Decisions 163–168: Dashboards and Administrative Corrections

## Decision #163 — Role-scoped dashboard endpoints

**Status:** Approved.

**Decision:** Phase 13 provides four read-only, live-query dashboard endpoints:
`GET /api/v1/dashboards/student`, `GET /api/v1/dashboards/university`,
`GET /api/v1/dashboards/organization`, and `GET /api/v1/dashboards/admin`. Every endpoint sets
`Cache-Control: no-store`. Counts and short lists use a shared `{ count, items, truncated }` shape.
Dashboard behavior requires no new database tables.

## Decision #164 — Dashboard attention and list rules

**Status:** Approved.

**Decision:** The Admin student-attention list includes active attachments with missing periods,
logs needing revision, or a final evaluation overdue after the attachment end date. Missing and late
periods reuse the existing TypeScript period helpers. The Admin attention scan is capped at 200
active attachments and reports both the scanned count and truncation; it returns at most one item per
student. Dashboard lists are capped consistently and retain full counts with a truncation flag.
`DASHBOARD_STARTING_SOON_DAYS` is a non-negative integer and defaults to 7; starting-soon checks use
the database UTC date.

## Decision #165 — Enumerated administrative corrections

**Status:** Approved.

**Decision:** Phase 13 provides exactly four Admin-only corrections: confirmed student profile fields,
organization descriptive name, confirmed attachment dates without logs, and Organization Supervisor
reassignment on a non-terminal attachment. Every correction requires a reason of 10–1000 characters.
Audits record changed field names and the reason only, never corrected values. An unchanged correction
is a no-op and writes no audit or result row.

## Decision #166 — Student profile corrections

**Status:** Approved.

**Decision:** Student profile corrections require a `CONFIRMED` registration and reuse the existing
self-service profile validation and field rules. The enumerated editable fields are university,
faculty, department, course, year of study, phone, and expected graduation. Registration number,
registration status, and other registration metadata are not editable through this correction flow.

## Decision #167 — Attachment date corrections

**Status:** Approved.

**Decision:** Attachment dates may be corrected only while the attachment is `CONFIRMED` and before
any weekly logs exist. Corrections use the existing attachment-date rules: the start date must not be
in the past under the database clock, the end date must follow the start date, and the attachment
length must not exceed 12 months. Successful corrections notify the student, the assigned
Organization Supervisor, and the assigned University Supervisor.

## Decision #168 — Organization Supervisor reassignment

**Status:** Approved.

**Decision:** Admin reassignment of an attachment's Organization Supervisor is allowed only while
the attachment is non-terminal. The replacement must be an active supervisor profile belonging to
the attachment's organization. The correction updates the attachment assignment and audit metadata
with the from and to profile IDs, and sends separate notifications to the removed and assigned
supervisors. Reassignment does not rewrite application claim history.
