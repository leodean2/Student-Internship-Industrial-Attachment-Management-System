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

const codeField = z
  .string()
  .regex(
    /^[A-Z][A-Z0-9_]{2,49}$/,
    "Code must be 3-50 characters: capital letters, digits and underscores, starting with a letter.",
  );

export const DOCUMENT_CATEGORIES = ["APPLICATION_SUPPORTING", "ATTACHMENT_PERIOD"] as const;
export const categorySchema = z.enum(DOCUMENT_CATEGORIES);
export const idSchema = z.string().min(1).max(100);

export const listQuerySchema = z.strictObject({
  category: categorySchema.optional(),
  isActive: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: idSchema.optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

export const createBodySchema = z.strictObject({
  category: categorySchema,
  code: codeField,
  name: trimmed(2, 100, "Name"),
  isRequired: z.boolean().default(false),
});
export type CreateInput = z.infer<typeof createBodySchema>;

export const updateBodySchema = z
  .strictObject({
    name: trimmed(2, 100, "Name").optional(),
    isRequired: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: "At least one field is required." });
export type UpdateInput = z.infer<typeof updateBodySchema>;
