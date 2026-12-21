import { z } from "zod";

export const parentIdSchema = z.string().uuid();
export const uploadFieldsSchema = z.object({ documentTypeId: z.string().uuid() }).strict();
export const typesQuerySchema = z
  .object({ category: z.enum(["APPLICATION_SUPPORTING", "ATTACHMENT_PERIOD"]) })
  .strict();
export const downloadQuerySchema = z
  .object({ version: z.coerce.number().int().positive().optional() })
  .strict();
