import { z } from "zod";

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

export const terminateBodySchema = z.strictObject({
  attachmentId: z.string().uuid(),
  reasonCategoryId: z.string().min(1).max(100),
  reasonDescription: trimmed(10, 500, "Description"),
});
export type TerminateInput = z.infer<typeof terminateBodySchema>;

export const adminTerminationListQuerySchema = z.strictObject({
  awaitingClearance: z
    .enum(["true"])
    .transform(() => true as const)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});
export type AdminTerminationListQuery = z.infer<typeof adminTerminationListQuerySchema>;
