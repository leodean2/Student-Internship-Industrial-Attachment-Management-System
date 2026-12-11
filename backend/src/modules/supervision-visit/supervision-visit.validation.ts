import { z } from "zod";

const requiredText = (label: string) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1, `${label} is required.`).max(4000, `${label} must be at most 4000 characters.`));

const optionalText = (label: string, max: number) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(max, `${label} must be at most ${max} characters.`))
    .nullish()
    .transform((value) => (value ? value : null));

export const createVisitBodySchema = z.strictObject({
  visitDate: z.string().datetime({ offset: true }).transform((value) => new Date(value)),
  visitType: optionalText("Visit type", 100),
  summary: requiredText("Summary"),
  observations: requiredText("Observations"),
  recommendations: requiredText("Recommendations"),
});
export type CreateVisitInput = z.infer<typeof createVisitBodySchema>;

export const acknowledgeVisitBodySchema = z.strictObject({
  comment: optionalText("Comment", 2000),
});
export type AcknowledgeVisitInput = z.infer<typeof acknowledgeVisitBodySchema>;
