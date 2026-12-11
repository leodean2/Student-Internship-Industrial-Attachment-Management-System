-- Phase 8-0: weekly log integrity (two CHECKs, no new columns, no Prisma schema change).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "weekly_logs"
              WHERE "status" IN ('REVIEWED', 'NEEDS_REVISION') AND "reviewedById" IS NULL) THEN
    RAISE EXCEPTION '8-0: REVIEWED/NEEDS_REVISION logs without reviewedById exist; a reviewer cannot be invented';
  END IF;
  IF EXISTS (SELECT 1 FROM "weekly_logs" WHERE "status" <> 'DRAFT' AND btrim("activities") = '') THEN
    RAISE EXCEPTION '8-0: non-draft logs with blank activities exist';
  END IF;
END $$;

ALTER TABLE "weekly_logs"
  ADD CONSTRAINT "ck_weekly_log_reviewer_required"
    CHECK ("status" NOT IN ('REVIEWED', 'NEEDS_REVISION') OR "reviewedById" IS NOT NULL),
  ADD CONSTRAINT "ck_weekly_log_submitted_content"
    CHECK ("status" = 'DRAFT' OR btrim("activities") <> '');

-- The live CHECK set on weekly_logs must now be exactly these five.
DO $$
DECLARE
  actual   text[];
  expected text[] := ARRAY[
    'ck_weekly_log_org_verification_paired', 'ck_weekly_log_period_positive',
    'ck_weekly_log_revision_comment', 'ck_weekly_log_reviewer_required', 'ck_weekly_log_submitted_content'
  ];
BEGIN
  SELECT array_agg(conname::text) INTO actual
    FROM pg_constraint
   WHERE contype = 'c' AND conrelid = 'weekly_logs'::regclass;
  IF NOT (actual @> expected AND actual <@ expected) THEN
    RAISE EXCEPTION '8-0: unexpected CHECK set on weekly_logs: %', actual;
  END IF;
END $$;
