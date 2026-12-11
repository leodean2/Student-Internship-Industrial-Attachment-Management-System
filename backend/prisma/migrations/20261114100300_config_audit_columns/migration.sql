-- Existing rows get migration-time createdAt (not historical creation dates);
-- createdByUserId stays NULL for legacy rows.
ALTER TABLE "termination_reason_categories"
  ADD COLUMN "createdByUserId" TEXT,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "termination_reason_categories"
  ADD CONSTRAINT "termination_reason_categories_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "document_type_configs"
  ADD COLUMN "createdByUserId" TEXT,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "document_type_configs"
  ADD CONSTRAINT "document_type_configs_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
