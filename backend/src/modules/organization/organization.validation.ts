import { z } from "zod";

export const ORGANIZATION_STATUSES = ["PROPOSED", "APPROVED", "ACTIVE", "REJECTED", "SUSPENDED"] as const;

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

export const listQuerySchema = z.strictObject({
  status: z.enum(ORGANIZATION_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export const createBodySchema = z.strictObject({ name: trimmed(2, 150, "Name") });
export type CreateInput = z.infer<typeof createBodySchema>;

export const rejectBodySchema = z.strictObject({ reason: trimmed(10, 500, "Reason") });
export type RejectInput = z.infer<typeof rejectBodySchema>;

export const suspendBodySchema = z.strictObject({ reason: trimmed(10, 500, "Reason") });
export type SuspendInput = z.infer<typeof suspendBodySchema>;

export const emptyBodySchema = z.strictObject({});
export const organizationIdSchema = z.string().uuid();
