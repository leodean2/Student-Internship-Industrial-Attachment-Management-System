import { z } from "zod";
import { createUpdateStudentProfileSchema } from "../student-profile/student-profile.validation";

const reason = z.string().trim().min(10).max(1000);

export const correctionIdSchema = z.string().uuid();

function parseDateOnly(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
  return valid ? date : null;
}

const dateOnly = z.string().transform((value, ctx) => {
  const date = parseDateOnly(value);
  if (!date) {
    ctx.addIssue({ code: "custom", message: "Use a valid date in YYYY-MM-DD format." });
    return z.NEVER;
  }
  return date;
});

export const profileCorrectionSchema = z.strictObject({
  changes: createUpdateStudentProfileSchema(),
  reason,
});

export const organizationCorrectionSchema = z.strictObject({
  name: z
    .string()
    .transform((value) => value.trim().replace(/\s+/g, " "))
    .pipe(z.string().min(2, "Name must be 2 to 200 characters.").max(200, "Name must be 2 to 200 characters.")),
  reason,
});

export const attachmentDatesCorrectionSchema = z.strictObject({
  startDate: dateOnly,
  endDate: dateOnly,
  reason,
});

export const organizationSupervisorCorrectionSchema = z.strictObject({
  organizationSupervisorProfileId: z.string().uuid(),
  reason,
});

export type ProfileCorrectionInput = z.infer<typeof profileCorrectionSchema>;
export type OrganizationCorrectionInput = z.infer<typeof organizationCorrectionSchema>;
export type AttachmentDatesCorrectionInput = z.infer<typeof attachmentDatesCorrectionSchema>;
export type OrganizationSupervisorCorrectionInput = z.infer<typeof organizationSupervisorCorrectionSchema>;
