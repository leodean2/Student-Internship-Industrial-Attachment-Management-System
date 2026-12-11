import { Router, type RequestHandler } from "express";
import { requireRole } from "../auth/auth.middleware";
import type { EvaluationCriteriaService } from "./evaluation-criteria.service";
import { evaluationTypeSchema, replaceSetBodySchema } from "./evaluation-criteria.validation";

export function createEvaluationCriteriaRouter(
  service: EvaluationCriteriaService,
  authenticate: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireRole("ADMIN"));

  router.get("/sets/:type", async (req, res, next) => {
    try {
      const criteria = await service.getActiveSet(req.actor!, evaluationTypeSchema.parse(req.params.type));
      res.setHeader("Cache-Control", "no-store");
      res.json({ criteria });
    } catch (error) {
      next(error);
    }
  });

  router.put("/sets/:type", async (req, res, next) => {
    try {
      const criteria = await service.replaceActiveSet(
        req.actor!,
        evaluationTypeSchema.parse(req.params.type),
        replaceSetBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ criteria });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
