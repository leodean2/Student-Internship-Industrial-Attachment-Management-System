import { z } from "zod";
import { EVALUATION_TYPES } from "./evaluation-criteria.seed-data";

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

export const CRITERIA_MAX = 20;
const TOTAL_HUNDREDTHS = 10_000;

export const evaluationTypeSchema = z.enum(EVALUATION_TYPES);

const weightField = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/, "Weight must be a decimal with at most two decimal places.")
  .refine((value) => {
    const hundredths = toHundredths(value);
    return hundredths > 0 && hundredths <= TOTAL_HUNDREDTHS;
  }, "Weight must be greater than 0 and at most 100.00.");

const codeField = z
  .string()
  .regex(
    /^[A-Z][A-Z0-9_]{2,49}$/,
    "Code must be 3-50 characters: capital letters, digits and underscores, starting with a letter.",
  );

export const criterionInputSchema = z.strictObject({
  code: codeField,
  name: trimmed(2, 100, "Name"),
  weight: weightField,
});
export type CriterionInput = z.infer<typeof criterionInputSchema>;

export function toHundredths(weight: string): number {
  const [whole = "", fraction = ""] = weight.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function formatHundredths(hundredths: number): string {
  return `${Math.trunc(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`;
}

export interface SetIssue {
  path: string;
  message: string;
}

export function setIssues(criteria: readonly CriterionInput[]): SetIssue[] {
  const issues: SetIssue[] = [];
  if (criteria.length === 0) issues.push({ path: "criteria", message: "At least one criterion is required." });
  const seen = new Set<string>();
  criteria.forEach((criterion, index) => {
    if (seen.has(criterion.code)) {
      issues.push({ path: `criteria.${index}.code`, message: `Duplicate code ${criterion.code} in this request.` });
    }
    seen.add(criterion.code);
  });
  const total = criteria.reduce((sum, criterion) => sum + toHundredths(criterion.weight), 0);
  if (!Number.isFinite(total) || total !== TOTAL_HUNDREDTHS) {
    issues.push({
      path: "criteria",
      message: `Weights total ${Number.isFinite(total) ? formatHundredths(total) : "an invalid value"}; they must total exactly 100.00.`,
    });
  }
  return issues;
}

export const replaceSetBodySchema = z
  .strictObject({ criteria: z.array(criterionInputSchema).min(1).max(CRITERIA_MAX) })
  .superRefine((value, ctx) => {
    for (const issue of setIssues(value.criteria)) {
      ctx.addIssue({ code: "custom", path: issue.path.split("."), message: issue.message });
    }
  });
export type ReplaceSetInput = z.infer<typeof replaceSetBodySchema>;
