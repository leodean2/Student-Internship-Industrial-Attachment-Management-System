-- Phase 6-0 correction: replace the unapproved cancelledByType design with the approved one.
-- Guards: refuse if rows exist that the change would destroy or that cannot satisfy the new rules.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "attachment_applications" WHERE "cancelledByType" IS NOT NULL) THEN
    RAISE EXCEPTION 'correction: cancelledByType holds data; refusing to drop it silently';
  END IF;
  IF EXISTS (SELECT 1 FROM "attachment_applications" WHERE "status" = 'DECLINED') THEN
    RAISE EXCEPTION 'correction: DECLINED applications exist; declinedAt cannot be backfilled without inventing a value';
  END IF;
  IF EXISTS (SELECT 1 FROM "attachment_applications"
              WHERE "status" = 'CANCELLED' AND ("cancelledAt" IS NULL OR "cancelledById" IS NULL)) THEN
    RAISE EXCEPTION 'correction: CANCELLED applications without cancellation metadata exist';
  END IF;
  IF EXISTS (SELECT 1 FROM "attachment_applications"
              WHERE "status" IN ('CLAIMED', 'ACCEPTED') AND "claimedBySupervisorId" IS NULL) THEN
    RAISE EXCEPTION 'correction: CLAIMED/ACCEPTED applications without claimedBySupervisorId exist';
  END IF;
  IF EXISTS (SELECT 1 FROM "attachment_applications"
              WHERE "status" IN ('APPROVED', 'REJECTED', 'CLAIMED', 'ACCEPTED') AND "reviewedById" IS NULL) THEN
    RAISE EXCEPTION 'correction: reviewed-state applications without reviewedById exist';
  END IF;
  IF EXISTS (SELECT 1 FROM "attachment_applications"
              WHERE "status" = 'ADMIN_CREATED' AND "studentAcknowledgedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'correction: ADMIN_CREATED applications that are already acknowledged exist';
  END IF;
END $$;

-- Strict drops: a wrong name fails the migration instead of being skipped.
ALTER TABLE "attachment_applications"
  DROP CONSTRAINT "ck_application_cancel_type_paired",
  DROP CONSTRAINT "ck_application_cancel_type_valid",
  DROP CONSTRAINT "ck_application_cancel_paired",
  DROP CONSTRAINT "ck_application_cancel_only_when_cancelled",
  DROP CONSTRAINT "ck_application_cancellation_reason";

ALTER TABLE "attachment_applications" DROP COLUMN "cancelledByType";
ALTER TABLE "attachment_applications" ADD COLUMN "declinedAt" TIMESTAMP(3);

ALTER TABLE "attachment_applications"
  ADD CONSTRAINT "ck_application_claim_required"
    CHECK ("status" NOT IN ('CLAIMED', 'ACCEPTED', 'DECLINED') OR "claimedBySupervisorId" IS NOT NULL),
  ADD CONSTRAINT "ck_application_review_required"
    CHECK ("status" NOT IN ('APPROVED', 'REJECTED', 'CLAIMED', 'ACCEPTED', 'DECLINED') OR "reviewedById" IS NOT NULL),
  ADD CONSTRAINT "ck_application_ack_pending"
    CHECK ("status" <> 'ADMIN_CREATED' OR "studentAcknowledgedAt" IS NULL),
  ADD CONSTRAINT "ck_application_decline_recorded"
    CHECK ("status" <> 'DECLINED' OR "declinedAt" IS NOT NULL),
  ADD CONSTRAINT "ck_application_cancel_recorded"
    CHECK ("status" <> 'CANCELLED' OR ("cancelledAt" IS NOT NULL AND "cancelledById" IS NOT NULL));

-- The live CHECK set on this table must now be exactly the nine approved names.
DO $$
DECLARE
  actual   text[];
  expected text[] := ARRAY[
    'ck_application_ack_pending', 'ck_application_cancel_recorded', 'ck_application_claim_paired',
    'ck_application_claim_required', 'ck_application_decline_reason', 'ck_application_decline_recorded',
    'ck_application_rejection_reason', 'ck_application_review_paired', 'ck_application_review_required'
  ];
BEGIN
  SELECT array_agg(conname::text) INTO actual
    FROM pg_constraint
   WHERE contype = 'c' AND conrelid = 'attachment_applications'::regclass;
  IF NOT (actual @> expected AND actual <@ expected) THEN
    RAISE EXCEPTION 'correction: unexpected CHECK set on attachment_applications: %', actual;
  END IF;
END $$;