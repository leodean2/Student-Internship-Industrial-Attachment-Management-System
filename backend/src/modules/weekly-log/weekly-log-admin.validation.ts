import { z } from "zod";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import { isQueueCursor } from "./weekly-log-review.cursor";

export const adminLogListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().refine(isQueueCursor).optional(),
  status: z.enum(["DRAFT", "SUBMITTED", "NEEDS_REVISION", "REVIEWED"]).optional(),
  attachmentId: attachmentIdSchema.optional(),
});

export type AdminLogListQuery = z.infer<typeof adminLogListQuerySchema>;
