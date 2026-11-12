# Decisions 91–95: Batch B/C Conventions

## Decision #91 — Payload scrubbing on SENT and terminal FAILED (amends #54)

**Status:** Approved.

**Context:** Decision #54 established that the email outbox stores structured payload JSON for
template rendering. After a message is sent or permanently failed, retaining the payload
(which may contain security-sensitive links such as `acceptanceUrl`, `verificationUrl`,
`resetUrl`) beyond its useful lifetime is unnecessary and increases exposure.

**Decision:** `outbox.repository.ts` sets `payload = NULL` and `claimToken = NULL` in the
same `UPDATE` that sets `status = 'SENT'` (via `markSent`) and in the `UPDATE` that sets
`status = 'FAILED'` (via `markFailed`). The payload is also nulled on `scheduleRetry` to
avoid stale data between retries.

**Consequence:** A `SENT` or `FAILED` row's payload column is always NULL. The email worker
and any administrative queries must not expect payload content after terminal disposition.

---

## Decision #92 — 24-hour email verification token lifetime

**Status:** Approved.

**Context:** A verification link is sent once; the user must follow it before it expires.
Too short a window (e.g. 1 hour) causes friction for users who do not check email promptly.
Too long (e.g. 7 days) leaves a larger window for a stolen link to be used.

**Decision:** `EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000` (24 hours), stored in
`email-verification-token.repository.ts`. The expiry is computed from the database clock at
insert time (`clock_timestamp() + 24h`) so it is not affected by application-server clock
skew.

**Consequence:** Verification links expire after 24 hours. A student who misses the window
must trigger a resend (not yet implemented; recorded as future work).

---

## Decision #93 — C1-F student profile validation ranges

**Status:** Approved.

**Context:** The student profile update endpoint (C1-F) accepts seven optional fields.
Ranges must be tight enough to reject garbage while permitting all valid real-world values.

**Decision:**
- Text fields (university, faculty, department, course): 2–150 characters after trim.
- Year of study: integer 1–7 inclusive (covers 3-year, 4-year, and 5-year programmes with
  one repeat year of margin).
- Expected graduation date: today to 8 years ahead (UTC calendar dates only, `YYYY-MM-DD`).
- Phone number: Kenyan E.164 format (`+2547xxxxxxxx` or local `07xxxxxxxx` normalised to
  E.164), validated by `KENYA_E164 = /^\+254\d{9}$/`.

**Implementation:** `src/modules/student-profile/student-profile.validation.ts`,
`src/modules/student-profile/phone.ts`, `src/modules/student-profile/student-profile.completeness.ts`.

**Consequence:** Non-Kenyan phone numbers are rejected. Graduation dates in the past or
beyond 8 years are rejected. All ranges are tested in
`tests/unit/student-profile/`.

---

## Decision #94 — Registration-number confirmation module and HOD reviewer authority

**Status:** Approved.

**Context:** A student's registration number must be verified against an imported roster
before the account is activated. This requires a human reviewer with scoped authority.

**Decision:**
1. A new `registration-review` module handles the confirm/reject/correct workflow (C1-D3).
2. A new `registration-reviewer` module manages the grant/revoke of reviewer authority (C1-D1).
3. Reviewer authority is scoped by `departmentCode`. A reviewer may only act on profiles
   whose `registrationDepartmentCode` matches one of their active grants.
4. Only `UNIVERSITY_SUPERVISOR` role users may be granted reviewer authority. The grant is
   made by an `ADMIN`.
5. `lockActiveDepartments` uses `FOR SHARE` to prevent concurrent revocation from racing a
   decision in progress. `lockById` on `student_profiles` uses `FOR UPDATE` to serialize
   concurrent confirm/reject/correct calls.
6. `activateUser` guards on `emailVerifiedAt IS NOT NULL` as well as
   `status = 'PENDING_VERIFICATION'`, preventing activation of a student whose verification
   was cleared between the check and the update.

**Consequence:** A student cannot be activated without both email verification and a
reviewer-confirmed registration number. All locking properties are verified by integration
tests in `tests/integration/registration-review.integration.test.ts` and
`tests/integration/registration-reviewer.integration.test.ts`.

---

## Decision #95 — C3 §5 reactivation out of scope for phases 1–4

**Status:** Approved (scope boundary).

**Context:** C3 §5 describes reactivating a previously deactivated account. This requires
re-entering the registration-review workflow from a deactivated state, which involves
additional state-machine transitions not needed by any phase 1–4 feature.

**Decision:** Account reactivation is explicitly out of scope for phases 1–4. The
`account-deactivation` module sets `status = 'INACTIVE'` and that is a terminal state for
this phase. No reactivation endpoint, service method, or migration is included.

**Consequence:** A deactivated account cannot be reactivated through the system. This is
recorded as a known gap to be addressed in a later phase when the full C3 workflow is
implemented.
