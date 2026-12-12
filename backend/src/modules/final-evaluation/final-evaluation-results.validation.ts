import { z } from "zod";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import { isQueueCursor } from "../weekly-log/weekly-log-review.cursor";

export const adminResultsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().refine(isQueueCursor).optional(),
    attachmentId: attachmentIdSchema.optional(),
  })
  .strict();

export const reopenSchema = z.object({ reason: z.string().trim().min(10).max(1000) }).strict();

export type AdminResultsQuery = z.infer<typeof adminResultsQuerySchema>;
export type ReopenInput = z.infer<typeof reopenSchema>;
