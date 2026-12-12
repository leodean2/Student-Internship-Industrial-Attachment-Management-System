import { z } from "zod";

const outcome = z.enum(["SATISFACTORY", "UNSATISFACTORY", "INCOMPLETE"]);

export const saveFinalDraftSchema = z
  .object({
    ratings: z
      .array(
        z
          .object({
            criterionId: z.string().uuid(),
            rating: z.number().int().min(0).max(100),
            comment: z.string().trim().max(1000).nullable().optional(),
          })
          .strict(),
      )
      .max(50),
    outcome: outcome.nullable().optional(),
  })
  .strict();

export const finalizeFinalEvaluationSchema = z.object({ outcome }).strict();

export type SaveFinalDraftInput = z.infer<typeof saveFinalDraftSchema>;
export type FinalizeFinalEvaluationInput = z.infer<typeof finalizeFinalEvaluationSchema>;
