import { Router, type RequestHandler } from "express";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import { pageOf } from "../../shared/pagination";
import { encodeQueueCursor } from "./weekly-log-review.cursor";
import type { WeeklyLogAdminService } from "./weekly-log-admin.service";
import { adminLogListQuerySchema } from "./weekly-log-admin.validation";
import { periodNumberParam } from "./weekly-log.validation";

export function createWeeklyLogAdminRouter(
  service: WeeklyLogAdminService,
  authenticate: RequestHandler,
  requireAdmin: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);

  router.get("/", async (req, res, next) => {
    try {
      const query = adminLogListQuerySchema.parse(req.query);
      const rows = await service.list(req.actor!, { ...query, limit: query.limit + 1 });
      res.setHeader("Cache-Control", "no-store");
      res.json(pageOf(rows, query.limit, (row) => encodeQueueCursor(row.createdAt, row.logId)));
    } catch (error) {
      next(error);
    }
  });

  router.get("/:attachmentId/periods", async (req, res, next) => {
    try {
      const view = await service.periods(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:attachmentId/:periodNumber", async (req, res, next) => {
    try {
      const view = await service.get(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        periodNumberParam.parse(req.params.periodNumber),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
