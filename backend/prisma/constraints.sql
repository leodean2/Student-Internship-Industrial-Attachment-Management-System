-- =============================================================================
-- constraints.sql
-- Constraints that Prisma's schema syntax cannot express. Apply as a follow-up
-- migration AFTER the baseline `prisma migrate dev` migration has created the
-- tables (e.g. save as prisma/migrations/<timestamp>_constraints/migration.sql).
-- Every statement cites the decision it implements (see data-model.md).
-- Table/column names match the @@map / field names in schema.prisma
-- (columns are camelCase and must be double-quoted).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- PARTIAL UNIQUE INDEXES  (#71)
-- -----------------------------------------------------------------------------
-- NOTE: these statements are already applied by migration 20261014171000_constraints. Do not edit them;
-- later constraints belong in their own migrations (for example, Decision #88's email CHECK).

-- #7/#34/#35: one unresolved application per student
CREATE UNIQUE INDEX "uq_application_one_unresolved_per_student"
  ON "attachment_applications" ("studentId")
  WHERE "status" IN ('ADMIN_CREATED','DRAFT','SUBMITTED','UNDER_REVIEW','APPROVED','CLAIMED');

-- #1: one ACTIVE attachment per student
CREATE UNIQUE INDEX "uq_attachment_one_active_per_student"
  ON "attachments" ("studentId")
  WHERE "status" = 'ACTIVE';

-- #67 (Option A): exactly one current FinalEvaluation per attachment
CREATE UNIQUE INDEX "uq_final_evaluation_one_current_per_attachment"
  ON "final_evaluations" ("attachmentId")
  WHERE "supersededAt" IS NULL;

-- #68: exactly one current version per document
CREATE UNIQUE INDEX "uq_document_version_one_current"
  ON "document_versions" ("documentId")
  WHERE "isCurrent" = true;

-- Phase 12-A: one document per parent and configured type.
CREATE UNIQUE INDEX "uq_document_one_per_application_type"
  ON "documents" ("attachmentApplicationId", "documentTypeId")
  WHERE "attachmentApplicationId" IS NOT NULL;

CREATE UNIQUE INDEX "uq_document_one_per_attachment_type"
  ON "documents" ("attachmentId", "documentTypeId")
  WHERE "attachmentId" IS NOT NULL;

-- -----------------------------------------------------------------------------
-- SINGLETON TABLE  (#61/#72)
-- -----------------------------------------------------------------------------

ALTER TABLE "reporting_schedule_config"
  ADD CONSTRAINT "ck_reporting_schedule_singleton" CHECK ("id" = 1),
  ADD CONSTRAINT "ck_reporting_period_length_positive" CHECK ("periodLengthDays" > 0);

ALTER TABLE "reporting_schedule_config"
  ADD CONSTRAINT "reporting_schedule_config_singleton_check" CHECK ("id" = 1);

ALTER TABLE "reporting_schedule_config"
  ADD CONSTRAINT "reporting_schedule_config_offset_nonnegative_check"
  CHECK ("submissionDeadlineOffsetDays" >= 0);

INSERT INTO "reporting_schedule_config" ("id", "periodLengthDays", "submissionDeadlineOffsetDays", "updatedAt")
VALUES (1, 7, 2, NOW())
ON CONFLICT ("id") DO NOTHING;

-- -----------------------------------------------------------------------------
-- ATTACHMENT  (#14, #61, #72)
-- NOTE: deliberately NO CHECK tying status to universitySupervisorId — that is
-- a service-layer precondition on the CONFIRMED->ACTIVE job (#36, #72 amendment).
-- -----------------------------------------------------------------------------

ALTER TABLE "attachments"
  ADD CONSTRAINT "ck_attachment_dates" CHECK ("endDate" >= "startDate"),
  ADD CONSTRAINT "ck_attachment_period_length_positive" CHECK ("reportingPeriodLengthDays" > 0),
  ADD CONSTRAINT "ck_attachment_outcome_only_when_terminal"
    CHECK ("outcome" IS NULL OR "status" IN ('COMPLETED','ENDED_EARLY'));

-- -----------------------------------------------------------------------------
-- ATTACHMENT APPLICATION  (#72)
-- -----------------------------------------------------------------------------

ALTER TABLE "attachment_applications"
  ADD CONSTRAINT "ck_application_rejection_reason"
    CHECK ("status" <> 'REJECTED' OR "rejectionReason" IS NOT NULL),
  ADD CONSTRAINT "ck_application_decline_reason"
    CHECK ("status" <> 'DECLINED' OR "declineReason" IS NOT NULL),
  ADD CONSTRAINT "ck_application_review_paired"
    CHECK (("reviewedById" IS NULL) = ("reviewedAt" IS NULL)),
  ADD CONSTRAINT "ck_application_claim_paired"
    CHECK (("claimedBySupervisorId" IS NULL) = ("claimedAt" IS NULL));

-- -----------------------------------------------------------------------------
-- TERMINATION RECORD  (#72)
-- -----------------------------------------------------------------------------

ALTER TABLE "termination_records"
  ADD CONSTRAINT "ck_termination_clearance_paired"
    CHECK (("clearanceGrantedAt" IS NULL) = ("clearanceGrantedByAdminId" IS NULL));

-- -----------------------------------------------------------------------------
-- WEEKLY LOG  (#19, #61, #72)
-- -----------------------------------------------------------------------------

ALTER TABLE "weekly_logs"
  ADD CONSTRAINT "ck_weekly_log_period_positive" CHECK ("periodNumber" >= 1),
  ADD CONSTRAINT "ck_weekly_log_revision_comment"
    CHECK ("status" <> 'NEEDS_REVISION' OR "revisionComment" IS NOT NULL),
  ADD CONSTRAINT "ck_weekly_log_org_verification_paired"
    CHECK (("orgVerifiedAt" IS NULL) = ("orgVerifiedBy" IS NULL));

-- -----------------------------------------------------------------------------
-- WEEKLY LOG INTEGRITY (Phase 8-0, #132, migration 20261127100000)
-- -----------------------------------------------------------------------------

ALTER TABLE "weekly_logs"
  ADD CONSTRAINT "ck_weekly_log_reviewer_required"
    CHECK ("status" NOT IN ('REVIEWED', 'NEEDS_REVISION') OR "reviewedById" IS NOT NULL),
  ADD CONSTRAINT "ck_weekly_log_submitted_content"
    CHECK ("status" = 'DRAFT' OR btrim("activities") <> '');

-- -----------------------------------------------------------------------------
-- EVALUATIONS  (#72) — ratings and scores are on a 0-100 scale
-- Weights summing to 100 across the ACTIVE criteria set is NOT a CHECK: it is
-- an aggregate across rows, enforced by the admin config service inside a
-- single transaction against the complete resulting active set.
-- -----------------------------------------------------------------------------

ALTER TABLE "evaluation_criteria"
  ADD CONSTRAINT "ck_criterion_weight_range" CHECK ("weight" > 0 AND "weight" <= 100);

ALTER TABLE "industry_evaluation_ratings"
  ADD CONSTRAINT "ck_industry_rating_range" CHECK ("rating" BETWEEN 0 AND 100);

ALTER TABLE "final_evaluation_ratings"
  ADD CONSTRAINT "ck_final_rating_range" CHECK ("rating" BETWEEN 0 AND 100);

ALTER TABLE "final_evaluations"
  ADD CONSTRAINT "ck_final_overall_score_range"
    CHECK ("overallScore" IS NULL OR "overallScore" BETWEEN 0 AND 100);

ALTER TABLE "final_evaluations"
  ADD CONSTRAINT "ck_final_evaluation_finalized_fields"
    CHECK ("status" <> 'FINALIZED' OR
      ("overallScore" IS NOT NULL AND "outcome" IS NOT NULL AND "finalizedAt" IS NOT NULL));

ALTER TABLE "industry_evaluations"
  ADD CONSTRAINT "ck_industry_evaluation_lock_paired"
    CHECK ("isLocked" = ("lockedAt" IS NOT NULL));

-- -----------------------------------------------------------------------------
-- NOTIFICATIONS (Phase 11)
-- -----------------------------------------------------------------------------

CREATE INDEX "ix_notifications_recipient_created"
  ON "notifications" ("recipientUserId", "createdAt" DESC, "id" DESC);

CREATE INDEX "ix_notifications_unread"
  ON "notifications" ("recipientUserId")
  WHERE "readAt" IS NULL;

CREATE UNIQUE INDEX "uq_notification_dedupe"
  ON "notifications" ("recipientUserId", "dedupeKey")
  WHERE "dedupeKey" IS NOT NULL;

ALTER TABLE "notifications"
  ADD CONSTRAINT "ck_notification_related_paired"
  CHECK (("relatedEntityType" IS NULL) = ("relatedEntityId" IS NULL));

-- -----------------------------------------------------------------------------
-- DOCUMENTS  (#68, #72)
-- -----------------------------------------------------------------------------

ALTER TABLE "documents"
  ADD CONSTRAINT "ck_document_exactly_one_parent"
    CHECK (num_nonnulls("attachmentApplicationId", "attachmentId") = 1);

ALTER TABLE "document_versions"
  ADD CONSTRAINT "ck_document_version_size_positive" CHECK ("sizeBytes" > 0);

CREATE FUNCTION "document_versions_guard_update"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."isCurrent" = true AND NEW."isCurrent" = false THEN
    IF NEW."documentId" IS DISTINCT FROM OLD."documentId"
       OR NEW."versionNumber" IS DISTINCT FROM OLD."versionNumber"
       OR NEW."storageKey" IS DISTINCT FROM OLD."storageKey"
       OR NEW."originalFilename" IS DISTINCT FROM OLD."originalFilename"
       OR NEW."mimeType" IS DISTINCT FROM OLD."mimeType"
       OR NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes"
       OR NEW."sha256" IS DISTINCT FROM OLD."sha256"
       OR NEW."uploadedByUserId" IS DISTINCT FROM OLD."uploadedByUserId"
       OR NEW."uploadedAt" IS DISTINCT FROM OLD."uploadedAt" THEN
      RAISE EXCEPTION 'document_versions rows are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'document_versions rows are immutable' USING ERRCODE = '23514';
END
$$;

CREATE TRIGGER "trg_document_versions_guard_update"
  BEFORE UPDATE ON "document_versions"
  FOR EACH ROW EXECUTE FUNCTION "document_versions_guard_update"();

-- -----------------------------------------------------------------------------
-- INVITATION  (#62/#72): organizationId present iff role = ORGANIZATION_SUPERVISOR
-- -----------------------------------------------------------------------------

ALTER TABLE "invitations"
  ADD CONSTRAINT "ck_invitation_role_org_pairing"
    CHECK (("role" = 'ORGANIZATION_SUPERVISOR') = ("organizationId" IS NOT NULL));

-- -----------------------------------------------------------------------------
-- ORGANIZATION LIFECYCLE
-- -----------------------------------------------------------------------------

ALTER TABLE "organizations"
  ADD CONSTRAINT "organizations_approval_metadata_check" CHECK (
    "status" NOT IN ('APPROVED', 'ACTIVE')
    OR ("approvedByUserId" IS NOT NULL AND "approvedAt" IS NOT NULL)
  ),
  ADD CONSTRAINT "organizations_rejection_metadata_check" CHECK (
    "status" <> 'REJECTED'
    OR ("rejectedByUserId" IS NOT NULL AND "rejectedAt" IS NOT NULL
        AND "rejectionReason" IS NOT NULL AND btrim("rejectionReason") <> '')
  ),
  ADD CONSTRAINT "organizations_suspension_metadata_check" CHECK (
    "status" <> 'SUSPENDED'
    OR ("suspendedByUserId" IS NOT NULL AND "suspendedAt" IS NOT NULL
        AND "suspensionReason" IS NOT NULL AND btrim("suspensionReason") <> '')
  );

-- -----------------------------------------------------------------------------
-- REGISTRATION REVIEWER (C1-D1): active department-scoped reviewer assignments
-- -----------------------------------------------------------------------------

CREATE UNIQUE INDEX "uq_registration_reviewers_active"
  ON "registration_reviewers" ("userId", "departmentCode")
  WHERE "revokedAt" IS NULL;

ALTER TABLE "registration_reviewers"
  ADD CONSTRAINT "ck_registration_reviewers_department_code"
    CHECK ("departmentCode" ~ '^[A-Z0-9]{2,10}$'),
  ADD CONSTRAINT "ck_registration_reviewers_revocation_consistent"
    CHECK (("revokedAt" IS NULL) = ("revokedByUserId" IS NULL));

-- -----------------------------------------------------------------------------
-- STUDENT ROSTER (C1-D2): normalized identifiers and exhaustive import counts
-- -----------------------------------------------------------------------------

ALTER TABLE "student_roster_entries"
  ADD CONSTRAINT "ck_roster_entries_number_normalized"
    CHECK ("registrationNumber" <> '' AND "registrationNumber" = upper(btrim("registrationNumber")));

ALTER TABLE "student_roster_imports"
  ADD CONSTRAINT "ck_roster_imports_counts"
    CHECK (
      "insertedCount" >= 0 AND "skippedCount" >= 0 AND "conflictCount" >= 0
      AND "invalidCount" >= 0 AND "duplicateCount" >= 0
      AND "rowCount" = "insertedCount" + "skippedCount" + "conflictCount" + "invalidCount" + "duplicateCount"
    );

-- -----------------------------------------------------------------------------
-- STUDENT REGISTRATION REVIEW (C1-D3): profile decision-state consistency
-- -----------------------------------------------------------------------------

ALTER TABLE "student_profiles"
  ADD CONSTRAINT "ck_student_profiles_confirmed_complete"
    CHECK ("registrationStatus" <> 'CONFIRMED' OR (
      "registrationNumber" IS NOT NULL AND "registrationDecidedAt" IS NOT NULL
      AND "registrationDecidedByUserId" IS NOT NULL AND "registrationDecisionBasis" IS NOT NULL
    )),
  ADD CONSTRAINT "ck_student_profiles_rejected_complete"
    CHECK ("registrationStatus" <> 'REJECTED' OR (
      "registrationNumber" IS NULL AND "rejectedRegistrationNumber" IS NOT NULL
      AND "registrationDecidedAt" IS NOT NULL AND "registrationDecidedByUserId" IS NOT NULL
      AND "registrationDecisionReason" IS NOT NULL
    )),
  ADD CONSTRAINT "ck_student_profiles_pending_has_number"
    CHECK ("registrationStatus" <> 'PENDING' OR "registrationNumber" IS NOT NULL);

-- -----------------------------------------------------------------------------
-- EMAIL OUTBOX  (#72)
-- -----------------------------------------------------------------------------

ALTER TABLE "email_outbox"
  ADD CONSTRAINT "ck_outbox_attempts_nonnegative" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "ck_outbox_sent_requires_timestamp"
    CHECK ("status" <> 'SENT' OR "sentAt" IS NOT NULL);

-- -----------------------------------------------------------------------------
-- REFRESH TOKEN SESSION CAP  (Decision #77)
-- A token can never outlive its session. (That every token in a rotation chain carries the SAME
-- sessionExpiresAt is a cross-row rule: enforced by the application, verified by verify-structure.sql.)
-- -----------------------------------------------------------------------------

ALTER TABLE "refresh_tokens"
  ADD CONSTRAINT "ck_refresh_token_within_session" CHECK ("expiresAt" <= "sessionExpiresAt");

-- -----------------------------------------------------------------------------
-- SEED: SYSTEM sentinel user  (#69)
-- Holds NO row in user_roles — structurally incapable of authenticating, being
-- assigned, or passing any role guard. Non-loginable placeholder password hash.
-- -----------------------------------------------------------------------------

INSERT INTO "users" ("id", "email", "passwordHash", "name", "status", "createdAt", "updatedAt")
VALUES ('00000000-0000-0000-0000-000000000001', 'system@internal.invalid', '!', 'SYSTEM', 'ACTIVE', NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;
