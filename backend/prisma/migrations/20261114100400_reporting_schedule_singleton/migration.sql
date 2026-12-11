-- Not blocked by the offset decision: no new NOT NULL column here.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "reporting_schedule_config" WHERE "id" <> 1) THEN
    RAISE EXCEPTION 'reporting_schedule_config has a row with id <> 1; resolve before adding CHECK (id = 1)';
  END IF;
END $$;

ALTER TABLE "reporting_schedule_config" ADD COLUMN "updatedByUserId" TEXT;

ALTER TABLE "reporting_schedule_config"
  ADD CONSTRAINT "reporting_schedule_config_updatedByUserId_fkey"
    FOREIGN KEY ("updatedByUserId") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "reporting_schedule_config"
  ADD CONSTRAINT "reporting_schedule_config_singleton_check" CHECK ("id" = 1);
