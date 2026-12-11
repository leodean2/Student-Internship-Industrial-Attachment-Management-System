import { z } from "zod";

export const ACTIVITIES_MAX = 4000;
export const ACTIVITIES_MIN_TO_SUBMIT = 20;
export const OPTIONAL_TEXT_MAX = 2000;

const activitiesField = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().max(ACTIVITIES_MAX, `Activities must be at most ${ACTIVITIES_MAX} characters.`));

const optionalText = (label: string) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(OPTIONAL_TEXT_MAX, `${label} must be at most ${OPTIONAL_TEXT_MAX} characters.`))
    .nullish()
    .transform((value) => (value ? value : null));

export const logContentBodySchema = z.strictObject({
  activities: activitiesField,
  skillsLearned: optionalText("Skills learned"),
  challenges: optionalText("Challenges"),
  reflection: optionalText("Reflection"),
});
export type LogContentInput = z.infer<typeof logContentBodySchema>;

export const periodNumberParam = z.coerce.number().int().min(1).max(500);
