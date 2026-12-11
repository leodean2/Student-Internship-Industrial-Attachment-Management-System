import { z } from "zod";
import { isQueueCursor } from "./weekly-log-review.cursor";

const trimmed = (min: number, max: number, label: string) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(min, `${label} must be at least ${min} characters.`)
        .max(max, `${label} must be at most ${max} characters.`),
    );

export const REVISION_COMMENT_MIN = 10;
export const REVISION_COMMENT_MAX = 1000;

export const reviewBodySchema = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("REVIEWED") }),
  z.strictObject({
    decision: z.literal("NEEDS_REVISION"),
    comment: trimmed(REVISION_COMMENT_MIN, REVISION_COMMENT_MAX, "Comment"),
  }),
]);
export type ReviewInput = z.infer<typeof reviewBodySchema>;

export const awaitingReviewQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().refine(isQueueCursor).optional(),
});
export type AwaitingReviewQuery = z.infer<typeof awaitingReviewQuerySchema>;
