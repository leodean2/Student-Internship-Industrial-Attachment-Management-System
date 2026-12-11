-- Backfill the existing singleton with the approved two-calendar-day offset,
-- then leave the column required without a permanent default.
ALTER TABLE "reporting_schedule_config"
  ADD COLUMN "submissionDeadlineOffsetDays" INTEGER NOT NULL DEFAULT 2;

ALTER TABLE "reporting_schedule_config"
  ALTER COLUMN "submissionDeadlineOffsetDays" DROP DEFAULT;

ALTER TABLE "reporting_schedule_config"
  ADD CONSTRAINT "reporting_schedule_config_offset_nonnegative_check"
  CHECK ("submissionDeadlineOffsetDays" >= 0);
