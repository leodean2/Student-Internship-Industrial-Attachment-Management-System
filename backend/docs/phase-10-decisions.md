# Phase 10 — Evaluation decision carry-forward

This note records the locked rules supplied for Phase 10 under D25–D28, D41, D16, D29, D33 and
D52, along with D51a and #65. It is a carry-forward summary, not a reconstruction of unavailable
original decision wording or a mapping of each individual rule to an individual legacy ID.

## Industry evaluation

- The attachment's assigned Organization Supervisor writes the industry evaluation.
- There is one industry evaluation per attachment.
- It can be written and edited, with version history, until the final evaluation is finalized.
- The University Supervisor cannot request revisions; there is no disputed state.

## Final evaluation

- Only the attachment's assigned University Supervisor writes the final evaluation.
- It begins as a private draft and is finalized using the active `FINAL` criteria.
- Finalization atomically stores the score and outcome, freezes the evaluation, snapshots the
  industry-evaluation version used, and completes the attachment unless it is already `ENDED_EARLY`.
- A finalized result does not change when criteria are subsequently changed.

## Outcomes, locking, and identity

- Outcomes are set on every terminal path, including early termination (D16).
- The attachment row is locked before evaluation rows (D52).
- Evaluation contents are never written to logs or audit metadata.
- An actor cannot evaluate an attachment where they are the student subject (D51a).
- `IndustryEvaluation.submittedByUserId` and `FinalEvaluation.universitySupervisorId` store user IDs,
  not profile IDs (#65).

## Reopening

- Reopening supersedes the old final evaluation and creates a new draft.
- Reopening a `COMPLETED` attachment moves it to `COMPLETION_PENDING`; an `ENDED_EARLY` attachment
  remains `ENDED_EARLY`.
- The industry evaluation remains locked after finalization and reopening.
- An Admin may trigger reopening and must provide a reason.

## Confirmed Phase 10 rules

- Industry evaluations may be written while the attachment is `ACTIVE`, `COMPLETION_PENDING`, or
  `ENDED_EARLY`. A current industry evaluation is required before finalization.
- Final evaluations may be finalized while the attachment is `COMPLETION_PENDING` or `ENDED_EARLY`.
  An early-ended attachment stays `ENDED_EARLY` when its outcome is recorded.
- Every industry save includes every active `INDUSTRY` criterion. A final draft may be partial, but
  finalization requires every active `FINAL` criterion.
- The final score is `sum(rating * weight) / 100`, rounded half-up to two decimals, using only
  `FINAL` ratings. The University Supervisor chooses the outcome; there is no pass threshold.
- Students see no evaluation before finalization. Afterward they see the final score, outcome,
  ratings, comments, and the industry evaluation version used. University Supervisors can read the
  assigned attachment's industry evaluation at any time; Organization Supervisors see only their own
  evaluation. Admins see finalized evaluations only.
- Finalization takes the same per-type advisory lock used by criteria-set replacement and seeding.
  The industry-version snapshot stores criterion code, name, weight, rating, and comment.
- Add CHECK constraints requiring finalized evaluations to have `overallScore`, `outcome`, and
  `finalizedAt`, and pairing `IndustryEvaluation.isLocked` with `lockedAt`.
- Keep Phase 5 protection that blocks name or weight changes after any rating references a criterion.

## 10-B confirmed rules

- A final draft may be partial, but a save may only contain distinct active `FINAL` criteria.
- Finalization is allowed only in `COMPLETION_PENDING` or `ENDED_EARLY`, and the complete active
  `FINAL` criterion set must be rated.
- The final score is calculated from integer hundredths as `sum(rating * weight) / 100`, with
  half-up rounding to two decimals. The University Supervisor chooses the outcome freely.
- A saved industry evaluation and a latest industry version are required before finalization.
- Finalizing atomically freezes the industry evaluation, records the final evaluation, and moves
  `COMPLETION_PENDING` to `COMPLETED`; `ENDED_EARLY` keeps that status and only receives the outcome.
- Audit metadata records only attachment/evaluation identifiers, the chosen outcome, and industry-
  version usage; scores, ratings, and comments remain out of audit metadata.

## 10-C confirmed rules

- Students see only the current finalized evaluation for their own attachment, including ratings,
  comments, and the used industry snapshot. During reopening they see no current finalized result.
- Admins see finalized evaluations only, including superseded rows in attachment history. Drafts
  are never exposed through result routes.
- Reopening is Admin-only and requires a reopen reason of 10–1000 characters.
- Reopen supersedes the finalized row and creates an empty draft for the assigned University
  Supervisor. It is not possible when the attachment has no assigned supervisor.
- Reopening `COMPLETED` moves it to `COMPLETION_PENDING`; reopening `ENDED_EARLY` keeps
  `ENDED_EARLY`. Reopening clears the attachment outcome in both cases.
- The old industry evaluation remains locked; reopening does not unlock or replace it.
