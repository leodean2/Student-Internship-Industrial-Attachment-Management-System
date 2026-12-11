import { Router, type RequestHandler } from "express";
import { emptyBodySchema } from "../application/application.validation";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import type { WeeklyLogService } from "./weekly-log.service";
import { logContentBodySchema, periodNumberParam } from "./weekly-log.validation";

export function createWeeklyLogRouter(
  service: WeeklyLogService,
  authenticate: RequestHandler,
  requireStudent: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireStudent);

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

  router.put("/:attachmentId/:periodNumber", async (req, res, next) => {
    try {
      const view = await service.saveDraft(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        periodNumberParam.parse(req.params.periodNumber),
        logContentBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:attachmentId/:periodNumber/submit", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const view = await service.submit(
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
