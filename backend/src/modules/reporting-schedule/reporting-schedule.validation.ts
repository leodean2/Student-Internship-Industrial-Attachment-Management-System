import { z } from "zod";

export const SUBMISSION_DEADLINE_OFFSET_MAX_DAYS = 365;

export const updateBodySchema = z.strictObject({
  submissionDeadlineOffsetDays: z.number().int().min(0).max(SUBMISSION_DEADLINE_OFFSET_MAX_DAYS),
});
export type UpdateInput = z.infer<typeof updateBodySchema>;
