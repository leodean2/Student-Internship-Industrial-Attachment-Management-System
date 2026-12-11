# Decisions 96–118: Applications and Attachment Lifecycle

## Decision #96 — Application creation states

**Status:** Approved.

**Context:** Student-created and Admin-created applications have different entry paths. An Admin-created application must not bypass student acknowledgement.

**Decision:** A student creates an application in `DRAFT`. An Admin creates one in `ADMIN_CREATED`, superseding the initial status in #6 per #34. Admin creation is not approval; the student must acknowledge the application.

**Consequence:** Admin-created applications remain pending until the student acknowledges them.

---

## Decision #97 — Unresolved application statuses

**Status:** Approved.

**Context:** The one-unresolved-application rule must agree with the application lifecycle.

**Decision:** Unresolved statuses are `ADMIN_CREATED`, `DRAFT`, `SUBMITTED`, `UNDER_REVIEW`, `APPROVED`, and `CLAIMED`; resolved statuses are `REJECTED`, `DECLINED`, `CANCELLED`, and `ACCEPTED`. The existing partial unique index enforces the unresolved-application rule and is extended from #7.

**Consequence:** A student may have at most one application in an unresolved status.

---

## Decision #98 — Submit, acknowledgement, and Admin review

**Status:** Approved.

**Context:** Student submissions and acknowledgements enter the same review workflow.

**Decision:** Submit and acknowledge move an application directly to `UNDER_REVIEW`. Acknowledge applies the same organization and profile checks as submit. The first Admin decision wins; in V1, the Admin who created the application may review it.

**Consequence:** No intermediate `SUBMITTED` transition is required before Admin review.

---

## Decision #99 — Organization eligibility during application transitions

**Status:** Approved.

**Context:** Organization suspension must not invalidate an operation already holding the required organization lock.

**Decision:** An organization must be `ACTIVE` to create, submit, claim, or accept an application. Approval and decline do not consult organization status. In-flight operations wait out a suspension.

**Consequence:** A suspension prevents new eligible transitions after it commits but does not interrupt an operation already in flight.

---

## Decision #100 — Profile completeness at submission

**Status:** Approved.

**Context:** Draft creation should remain possible before a student has completed their profile.

**Decision:** A complete profile is required at submit or acknowledge, not at draft creation. V1 does not store a profile snapshot on the application.

**Consequence:** The current profile is checked when the application enters review.

---

## Decision #101 — Attachment eligibility for applications

**Status:** Approved.

**Context:** Students with an ongoing attachment must not start another application.

**Decision:** A student with a `CONFIRMED`, `ACTIVE`, or `COMPLETION_PENDING` attachment cannot start an application. Eligibility is checked again at acceptance.

**Consequence:** Both application creation and acceptance enforce the attachment-in-progress rule.

---

## Decision #102 — Application cancellation

**Status:** Approved.

**Context:** Students and Admins need distinct cancellation authority.

**Decision:** A student may cancel their own application in `DRAFT`, `ADMIN_CREATED`, `UNDER_REVIEW`, or `APPROVED`, with an optional reason. An Admin may cancel any unresolved application, including `CLAIMED`, with a required reason. Reasons are stored on the application row and are never included in audit metadata.

**Consequence:** Cancellation is recorded on the application; the reason is not copied into the audit log.

---

## Decision #103 — Organization Supervisor visibility and authority

**Status:** Approved.

**Context:** Supervisors must not discover applications outside their organization or another supervisor's claim.

**Decision:** An Organization Supervisor sees an application only when it is `APPROVED` in one of their organizations or claimed by them; otherwise the application returns `404`. Only the claimant may act. V1 has no un-claim operation. Supervisor views expose only the student's name, university, course, and year of study.

**Consequence:** Visibility is scoped to the supervisor's organization and claim, and student data is minimized.

---

## Decision #104 — Application acceptance and attachment creation

**Status:** Approved.

**Context:** Acceptance must create a valid attachment and record the application transition atomically.

**Decision:** The supervisor supplies `startDate` and `endDate` in `YYYY-MM-DD` form. The start date cannot precede the database's current UTC date; the end date must be strictly after the start date and no more than 12 months later. Acceptance creates an `Attachment` in `CONFIRMED` with `universitySupervisorId` null and `reportingPeriodLengthDays` snapshotted from the reporting schedule. The attachment, `ACCEPTED` status, and two audit events are written atomically.

**Consequence:** A failed part of acceptance leaves no partial attachment, status transition, or audit trail.

---

## Decision #105 — Application decline

**Status:** Approved.

**Context:** A supervisor must be able to decline an application they claimed, including while its organization is suspended.

**Decision:** Only the claimant may decline. A reason is required, and `declinedAt` is recorded. Decline is allowed while the organization is suspended.

**Consequence:** Decline requires no active-organization check.

---

## Decision #106 — Admin application views and reasons

**Status:** Provisional.

**Context:** Admins need sufficient information to review applications without exposing unnecessary student profile data.

**Decision:** Admin application views include student identity and academic information, exclude phone, and include actor IDs. Admin rejection and cancellation reasons are 10–500 characters.

**Consequence:** Treat these view fields and reason bounds as provisional until confirmed.

---

## Decision #107 — Application lifecycle database integrity

**Status:** Approved.

**Context:** Application lifecycle state must remain valid in the database, including writes outside the service layer.

**Decision:** Phase 6 adds `declinedAt`, `cancelledAt`, `cancelledById`, and `cancellationReason`, with CHECK constraints `ck_application_claim_required`, `ck_application_review_required`, `ck_application_ack_pending`, `ck_application_decline_recorded`, and `ck_application_cancel_recorded`. The unresolved-application index pre-existed.

**Consequence:** Database constraints enforce the required lifecycle metadata; the existing index is not recreated.

---

## Decision #108 — Phase 7 assumptions without the source decisions

**Status:** Working assumption.

**Context:** The original text of D12–D16 and D36–D39 is unavailable.

**Decision:** Phase 7 proceeds using the application and attachment decisions recorded here as working assumptions. The retained rule from #36 is that a `CONFIRMED` attachment cannot become `ACTIVE` without an assigned University Supervisor. This is enforced by the service or lifecycle job, not a CHECK constraint.

**Consequence:** Phase 7 implementation must not treat the missing source text as verified or infer additional requirements from it.

---

## Decision #109 — Attachment activation

**Status:** Approved.

**Context:** A confirmed attachment may become active only after its start date and once all activation prerequisites are satisfied.

**Decision:** The lifecycle job moves an attachment from `CONFIRMED` to `ACTIVE` when `startDate` is on or before the database date, a University Supervisor is assigned, the student's account is `ACTIVE`, and the student has no other `ACTIVE` attachment. Organization status is not consulted. If the start date has arrived but no University Supervisor is assigned, the attachment remains `CONFIRMED` and is reported.

**Consequence:** Activation depends on database-date and student/supervisor eligibility, not organization status.

---

## Decision #110 — Completion pending

**Status:** Approved.

**Context:** Attachment completion requires a final evaluation and must not be inferred solely from its end date.

**Decision:** The lifecycle job moves an attachment from `ACTIVE` to `COMPLETION_PENDING` when `endDate` is before the database date. `COMPLETED` and its outcome are determined by the final evaluation per #25.

**Consequence:** The lifecycle job does not mark an attachment completed.

---

## Decision #111 — One lifecycle transition per job run

**Status:** Approved.

**Context:** An attachment may be eligible for activation and completion in the same run if its end date has passed.

**Decision:** The lifecycle job performs at most one transition per attachment per run. An attachment already past its end date when it becomes eligible is activated first and may move to `COMPLETION_PENDING` on a later run.

**Consequence:** Attachment transitions occur in order across separate job runs.

---

## Decision #112 — University Supervisor assignment

**Status:** Approved.

**Context:** University Supervisor assignments are managed administratively and may need correction.

**Decision:** Only an Admin may assign a University Supervisor. The supervisor must be an `ACTIVE` `UNIVERSITY_SUPERVISOR` with a profile. Assignment is allowed for any non-terminal attachment, reassignment is allowed, and the change is audited.

**Consequence:** Assignment and reassignment are explicit audited Admin operations.

---

## Decision #113 — Early attachment termination

**Status:** Approved.

**Context:** An attachment may need to end before its planned end date.

**Decision:** Early termination is allowed only from `CONFIRMED` or `ACTIVE`. Initiators may be the student, the attachment's Organization Supervisor, an Admin, or the assigned University Supervisor, subject to their scope. Termination creates a `TerminationRecord` containing category and description and immediately sets the attachment to `ENDED_EARLY`, with no approval step. Outcome remains null. Audit metadata does not contain the description.

**Consequence:** Termination is immediate and scoped; the description remains out of audit metadata.

---

## Decision #114 — Reapplication clearance after termination

**Status:** Approved.

**Context:** Some early termination categories require an Admin to clear a student before another application.

**Decision:** A termination category requiring Admin clearance blocks both student-created and Admin-created applications until clearance is granted. The clearance endpoint requires a termination record, a category that requires clearance, an uncleared record, and an Admin actor. Clearance fields and the audit event are written atomically.

**Consequence:** The clearance rule is shared by both application creation paths.

---

## Decision #115 — Replacement attachments

**Status:** Approved.

**Context:** A replacement attachment must retain provenance to the prior early-terminated attachment.

**Decision:** Replacement attachments use the normal application flow. At acceptance, `previousAttachmentId` is set atomically to the same student's most recent `ENDED_EARLY` attachment that has no successor. The unique constraint on `previousAttachmentId` protects against concurrent successors. The replacement snapshots its own reporting-week count.

**Consequence:** A prior attachment has at most one successor, and replacement reporting periods are independent.

---

## Decision #116 — Attachment lifecycle job execution

**Status:** Approved.

**Context:** Lifecycle transitions must be auditable, safe to preview, and resilient to an invalid individual attachment.

**Decision:** The lifecycle job is a one-shot script. It is a dry run by default; `--execute` is required to make changes. It uses the SYSTEM actor, records `job_runs` telemetry, uses the database clock for date decisions, and processes one transaction per attachment. A constraint violation is isolated to that attachment, rolled back, and the job continues. Scheduling is deferred to Phase 13.

**Consequence:** The job does not run as an always-on API process, and scheduling policy is out of scope until Phase 13.

---

## Decision #117 — Phase 7 attachment read scope

**Status:** Approved.

**Context:** Attachment reads are being delivered in phases.

**Decision:** Phase 7 includes Admin and student attachment reads. Organization and University Supervisor reads are deferred to their respective phases.

**Consequence:** Phase 7 does not add organization or University Supervisor attachment-read access.

---

## Decision #118 — MMU policy verification

**Status:** Approved.

**Context:** This prototype does not require institutional policy verification for these Phase 7 decisions.

**Decision:** No MMU policy verification is required for the Phase 7 decisions in this prototype.

**Consequence:** The recorded decisions are prototype assumptions and are not represented as MMU-verified policy.

---

## Decision #119 — Single early-termination endpoint

**Status:** Approved.

**Context:** Four initiator types need a consistent early-termination operation.

**Decision:** Early termination uses `POST /terminations`. The initiator is derived from the actor: an Admin or the assigned University Supervisor counts as UNIVERSITY, the attachment's student counts as STUDENT, and the attachment's Organization Supervisor counts as ORGANIZATION. An unrelated user gets 404. The category must exist and be active and is share-locked; the description is 10–500 characters, provisionally.

**Consequence:** Initiator authority is relationship-derived and not supplied by the request body.

---

## Decision #120 — Required reapplication clearance dependency

**Status:** Approved.

**Context:** Missing clearance wiring could silently bypass the reapplication rule.

**Decision:** The reapplication clearance gate is a required dependency of both application creation services. Missing wiring fails compilation instead of silently skipping the clearance check.

**Consequence:** Student-created and Admin-created applications cannot bypass an uncleared clearance-requiring termination.

---

## Decision #121 — Replacement linking lock order

**Status:** Approved.

**Context:** Replacement provenance must be selected safely at acceptance.

**Decision:** Acceptance locks in this order: application (`FOR UPDATE`), organization (`FOR SHARE`), most recent replaceable attachment (`FOR UPDATE`), then insert. Most recent means latest termination time, falling back to attachment `updatedAt` when there is no termination record. It extends #115.

**Consequence:** Replacement selection and linking are atomic with acceptance and protected by the predecessor unique index.
