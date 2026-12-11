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

export const APPLICATION_STATUSES = [
  "ADMIN_CREATED",
  "DRAFT",
  "SUBMITTED",
  "UNDER_REVIEW",
  "APPROVED",
  "CLAIMED",
  "ACCEPTED",
  "REJECTED",
  "DECLINED",
  "CANCELLED",
] as const;

export const applicationIdSchema = z.string().uuid();

export const createBodySchema = z.strictObject({ organizationId: z.string().uuid() });
export type CreateInput = z.infer<typeof createBodySchema>;

/** A draft's only editable field is its organization. */
export const updateDraftBodySchema = z.strictObject({ organizationId: z.string().uuid() });
export type UpdateDraftInput = z.infer<typeof updateDraftBodySchema>;

/** A student's cancellation reason is optional (an Admin's will be required in 6-B). */
export const cancelBodySchema = z.strictObject({ reason: trimmed(1, 500, "Reason").optional() });
export type CancelInput = z.infer<typeof cancelBodySchema>;

/** submit and acknowledge take no body. */
export const emptyBodySchema = z.strictObject({});

export const listMineQuerySchema = z.strictObject({
  status: z.enum(APPLICATION_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});
export type ListMineQuery = z.infer<typeof listMineQuerySchema>;
