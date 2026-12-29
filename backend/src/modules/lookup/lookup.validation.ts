import { z } from "zod";

export const directoryQuerySchema = z.strictObject({
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

export const organizationSupervisorQuerySchema = z.strictObject({ organizationId: z.string().uuid() });

export type DirectoryQuery = z.infer<typeof directoryQuerySchema>;
