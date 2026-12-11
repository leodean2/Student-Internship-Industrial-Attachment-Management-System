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

/** The only statuses an Organization Supervisor can ever see. */
export const ORG_VISIBLE_STATUSES = ["APPROVED", "CLAIMED", "ACCEPTED", "DECLINED", "CANCELLED"] as const;

/** Calendar dates as YYYY-MM-DD, parsed to midnight UTC. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD.")
  .transform((value, ctx) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      ctx.addIssue({ code: "custom", message: "This is not a real calendar date." });
      return z.NEVER;
    }
    return date;
  });

/** Shape-level rules only; rules requiring the database clock live in the service. */
export const acceptBodySchema = z
  .strictObject({ startDate: isoDate, endDate: isoDate })
  .superRefine((value, ctx) => {
    if (!(value.startDate instanceof Date) || !(value.endDate instanceof Date)) return;
    if (value.endDate.getTime() <= value.startDate.getTime()) {
      ctx.addIssue({ code: "custom", path: ["endDate"], message: "The end date must be after the start date." });
    }
  });
export type AcceptInput = z.infer<typeof acceptBodySchema>;

export const declineBodySchema = z.strictObject({ reason: trimmed(10, 500, "Reason") });
export type DeclineInput = z.infer<typeof declineBodySchema>;

export const orgListQuerySchema = z.strictObject({
  status: z.enum(ORG_VISIBLE_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});
export type OrgListQuery = z.infer<typeof orgListQuerySchema>;
