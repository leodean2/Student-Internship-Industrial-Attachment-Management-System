import { Router, type RequestHandler } from "express";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import type { FinalEvaluationService } from "./final-evaluation.service";
import { finalizeFinalEvaluationSchema, saveFinalDraftSchema } from "./final-evaluation.validation";

export function createFinalEvaluationRouter(
  service: FinalEvaluationService,
  authenticate: RequestHandler,
  requireUniversitySupervisor: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireUniversitySupervisor);

  router.get("/criteria", async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json({ items: await service.activeCriteria(req.actor!) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:attachmentId", async (req, res, next) => {
    try {
      const view = await service.get(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.put("/:attachmentId/draft", async (req, res, next) => {
    try {
      const view = await service.saveDraft(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        saveFinalDraftSchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:attachmentId/finalize", async (req, res, next) => {
    try {
      const view = await service.finalize(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        finalizeFinalEvaluationSchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
