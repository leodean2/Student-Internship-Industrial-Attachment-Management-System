import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import type { WeeklyLogOrgService } from "./weekly-log-org.service";
import { periodNumberParam } from "./weekly-log.validation";

const verifyBody = z.strictObject({ versionNumber: z.number().int().positive() });

export function createWeeklyLogOrgRouter(
  service: WeeklyLogOrgService,
  authenticate: RequestHandler,
  requireOrganizationSupervisor: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationSupervisor);

  router.get("/:attachmentId", async (req, res, next) => {
    try {
      const items = await service.list(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json({ items });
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

  router.post("/:attachmentId/:periodNumber/verify", async (req, res, next) => {
    try {
      const view = await service.verify(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        periodNumberParam.parse(req.params.periodNumber),
        verifyBody.parse(req.body).versionNumber,
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
