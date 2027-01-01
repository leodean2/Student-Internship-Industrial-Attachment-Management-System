import { z } from "zod";
import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import { ATTACHMENT_STATUSES, attachmentIdSchema } from "../attachment/attachment.validation";
import type { SupervisorAttachmentKind } from "./supervisor-attachment.repository";
import type { SupervisorAttachmentService } from "./supervisor-attachment.service";

const listQuerySchema = z.strictObject({
  status: z.enum(ATTACHMENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

export function createSupervisorAttachmentRouter(
  service: SupervisorAttachmentService,
  authenticate: RequestHandler,
  requireRole: RequestHandler,
  kind: SupervisorAttachmentKind = "university",
): Router {
  const router = Router();
  router.use(authenticate, requireRole);

  router.get("/", async (req, res, next) => {
    try {
      const query = listQuerySchema.parse(req.query);
      const rows = await service.listMine(req.actor!, { ...query, limit: query.limit + 1 }, kind);
      const { items, nextCursor } = pageOf(rows, query.limit, (row) => row.id);
      res.setHeader("Cache-Control", "no-store");
      res.json({ items, nextCursor });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const view = await service.getMine(req.actor!, attachmentIdSchema.parse(req.params.id), kind);
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
