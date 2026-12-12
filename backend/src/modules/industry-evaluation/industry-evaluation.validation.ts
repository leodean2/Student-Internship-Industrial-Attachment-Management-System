import { z } from "zod";

export const attachmentIdSchema = z.string().uuid();

export const saveIndustryEvaluationBodySchema = z.strictObject({
  ratings: z.array(
    z.strictObject({
      criterionId: z.string().uuid(),
      rating: z.number().int().min(0).max(100),
      comment: z.string().nullable().optional(),
    }),
  ),
});

export type SaveIndustryEvaluationInput = z.infer<typeof saveIndustryEvaluationBodySchema>;
