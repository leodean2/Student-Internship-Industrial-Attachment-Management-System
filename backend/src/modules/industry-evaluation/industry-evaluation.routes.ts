import { Router, type RequestHandler } from "express";
import type { IndustryEvaluationService } from "./industry-evaluation.service";
import { attachmentIdSchema, saveIndustryEvaluationBodySchema } from "./industry-evaluation.validation";

export function createIndustryEvaluationOrgRouter(
  service: IndustryEvaluationService,
  authenticate: RequestHandler,
  requireOrganizationSupervisor: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrganizationSupervisor);

  router.get("/:attachmentId", async (req, res, next) => {
    try {
      const view = await service.getForOrganizationSupervisor(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.put("/:attachmentId", async (req, res, next) => {
    try {
      const view = await service.saveForOrganizationSupervisor(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        saveIndustryEvaluationBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function createIndustryEvaluationUniversityRouter(
  service: IndustryEvaluationService,
  authenticate: RequestHandler,
  requireUniversitySupervisor: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireUniversitySupervisor);

  router.get("/:attachmentId", async (req, res, next) => {
    try {
      const view = await service.getForUniversitySupervisor(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
