import { Router, type RequestHandler } from "express";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import { pageOf } from "../../shared/pagination";
import type { WeeklyLogReviewService } from "./weekly-log-review.service";
import { awaitingReviewQuerySchema, reviewBodySchema } from "./weekly-log-review.validation";
import { periodNumberParam } from "./weekly-log.validation";
import { encodeQueueCursor } from "./weekly-log-review.cursor";

export function createWeeklyLogReviewRouter(
  service: WeeklyLogReviewService,
  authenticate: RequestHandler,
  requireUniversitySupervisor: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireUniversitySupervisor);

  router.get("/awaiting-review", async (req, res, next) => {
    try {
      const query = awaitingReviewQuerySchema.parse(req.query);
      const rows = await service.awaitingReview(req.actor!, { ...query, limit: query.limit + 1 });
      const { items, nextCursor } = pageOf(rows, query.limit, (row) => encodeQueueCursor(row.queuedAt, row.logId));
      res.setHeader("Cache-Control", "no-store");
      res.json({ items, nextCursor });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:attachmentId/periods", async (req, res, next) => {
    try {
      const overview = await service.periods(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json(overview);
    } catch (error) {
      next(error);
    }
  });

  router.get("/:attachmentId/:periodNumber", async (req, res, next) => {
    try {
      const view = await service.getLog(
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

  router.post("/:attachmentId/:periodNumber/review", async (req, res, next) => {
    try {
      const view = await service.review(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        periodNumberParam.parse(req.params.periodNumber),
        reviewBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
