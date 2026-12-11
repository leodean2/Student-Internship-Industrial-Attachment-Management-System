-- Preflight: existing APPROVED/ACTIVE/SUSPENDED rows would violate the new CHECKs,
-- and their missing metadata must not be invented.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "organizations"
    WHERE "status" IN ('APPROVED', 'ACTIVE', 'SUSPENDED')
  ) THEN
    RAISE EXCEPTION 'organizations has APPROVED/ACTIVE/SUSPENDED rows; report them and decide on backfill before this migration';
  END IF;
END $$;

ALTER TABLE "organizations"
  ADD COLUMN "approvedAt"        TIMESTAMP(3),
  ADD COLUMN "rejectedAt"        TIMESTAMP(3),
  ADD COLUMN "rejectedByUserId"  TEXT,
  ADD COLUMN "rejectionReason"   TEXT,
  ADD COLUMN "suspendedAt"       TIMESTAMP(3),
  ADD COLUMN "suspendedByUserId" TEXT,
  ADD COLUMN "suspensionReason"  TEXT,
  ADD COLUMN "reinstatedAt"      TIMESTAMP(3);

ALTER TABLE "organizations"
  ADD CONSTRAINT "organizations_rejectedByUserId_fkey"
    FOREIGN KEY ("rejectedByUserId") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "organizations_suspendedByUserId_fkey"
    FOREIGN KEY ("suspendedByUserId") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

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
