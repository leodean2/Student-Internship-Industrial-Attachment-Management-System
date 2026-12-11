DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "evaluation_criteria") THEN
    RAISE EXCEPTION 'evaluation_criteria is not empty; clear before adding NOT NULL code/evaluationType';
  END IF;
END $$;

CREATE TYPE "EvaluationType" AS ENUM ('INDUSTRY', 'FINAL');

ALTER TABLE "evaluation_criteria"
  ADD COLUMN "code"            TEXT NOT NULL,
  ADD COLUMN "evaluationType"  "EvaluationType" NOT NULL,
  ADD COLUMN "createdByUserId" TEXT,
  ADD COLUMN "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX "evaluation_criteria_code_key" ON "evaluation_criteria"("code");

ALTER TABLE "evaluation_criteria"
  ADD CONSTRAINT "evaluation_criteria_createdByUserId_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
