import { z } from "zod";
import { isQueueCursor } from "../weekly-log/weekly-log-review.cursor";

export const notificationListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    unread: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
    cursor: z.string().refine(isQueueCursor).optional(),
  })
  .strict();

export const notificationIdSchema = z.string().uuid();
