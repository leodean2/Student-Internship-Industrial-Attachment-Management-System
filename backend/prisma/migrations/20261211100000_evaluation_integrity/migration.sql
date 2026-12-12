ALTER TABLE "final_evaluations"
  ADD CONSTRAINT "ck_final_evaluation_finalized_fields"
    CHECK ("status" <> 'FINALIZED' OR
      ("overallScore" IS NOT NULL AND "outcome" IS NOT NULL AND "finalizedAt" IS NOT NULL));

ALTER TABLE "industry_evaluations"
  ADD CONSTRAINT "ck_industry_evaluation_lock_paired"
    CHECK ("isLocked" = ("lockedAt" IS NOT NULL));
