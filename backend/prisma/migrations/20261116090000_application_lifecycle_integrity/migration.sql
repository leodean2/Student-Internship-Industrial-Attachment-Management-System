-- Assert that the partial unique index on unresolved applications was created by an earlier migration.
-- This migration adds cancellation metadata and five new CHECK constraints.
-- The partial index intentionally excludes CANCELLED (and REJECTED/DECLINED/ACCEPTED) so a student
-- may have more than one cancelled application without violating the constraint.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename  = 'attachment_applications'
      AND indexname  = 'uq_application_one_unresolved_per_student'
  ) THEN
    RAISE EXCEPTION 'Required partial unique index uq_application_one_unresolved_per_student is missing; apply the constraints migration first';
  END IF;
END $$;

-- Cancellation metadata columns (all nullable; backfilled by application logic, not migration-time data)
ALTER TABLE "attachment_applications"
  ADD COLUMN "cancelledById"      TEXT,
  ADD COLUMN "cancelledAt"        TIMESTAMP(3),
  ADD COLUMN "cancellationReason" TEXT,
  ADD COLUMN "cancelledByType"    TEXT;

-- FK: cancelledById -> users (RESTRICT / NO ACTION, matching the pattern of reviewedById)
ALTER TABLE "attachment_applications"
  ADD CONSTRAINT "attachment_applications_cancelledById_fkey"
    FOREIGN KEY ("cancelledById") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

-- CHECK constraints for cancellation integrity
ALTER TABLE "attachment_applications"
  -- cancelledById and cancelledAt must be both set or both null
  ADD CONSTRAINT "ck_application_cancel_paired"
    CHECK (("cancelledById" IS NULL) = ("cancelledAt" IS NULL)),
  -- cancellation metadata only present on CANCELLED rows
  ADD CONSTRAINT "ck_application_cancel_only_when_cancelled"
    CHECK ("cancelledById" IS NULL OR "status" = 'CANCELLED'),
  -- CANCELLED rows must carry a non-empty reason
  ADD CONSTRAINT "ck_application_cancellation_reason"
    CHECK ("status" <> 'CANCELLED' OR ("cancellationReason" IS NOT NULL AND btrim("cancellationReason") <> '')),
  -- cancelledByType must be present when and only when cancelledById is present
  ADD CONSTRAINT "ck_application_cancel_type_paired"
    CHECK (("cancelledByType" IS NULL) = ("cancelledById" IS NULL)),
  -- cancelledByType is a closed set when present
  ADD CONSTRAINT "ck_application_cancel_type_valid"
    CHECK ("cancelledByType" IS NULL OR "cancelledByType" IN ('STUDENT', 'ADMIN', 'ORGANIZATION_SUPERVISOR'));