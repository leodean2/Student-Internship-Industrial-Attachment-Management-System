import { z } from "zod";
import { APPLICATION_STATUSES } from "./application.validation";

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

/** studentId is the StudentProfile id. */
export const adminCreateBodySchema = z.strictObject({
  studentId: z.string().uuid(),
  organizationId: z.string().uuid(),
});
export type AdminCreateInput = z.infer<typeof adminCreateBodySchema>;

export const adminRejectBodySchema = z.strictObject({ reason: trimmed(10, 500, "Reason") });
export type AdminRejectInput = z.infer<typeof adminRejectBodySchema>;

export const adminCancelBodySchema = z.strictObject({ reason: trimmed(10, 500, "Reason") });
export type AdminCancelInput = z.infer<typeof adminCancelBodySchema>;

export const adminListQuerySchema = z.strictObject({
  status: z.enum(APPLICATION_STATUSES).optional(),
  studentId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});
export type AdminListQuery = z.infer<typeof adminListQuerySchema>;
