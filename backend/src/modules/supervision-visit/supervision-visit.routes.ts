import { Router, type RequestHandler } from "express";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import type { SupervisionVisitService } from "./supervision-visit.service";
import { acknowledgeVisitBodySchema, createVisitBodySchema } from "./supervision-visit.validation";

export function createSupervisionVisitUniversityRouter(
  service: SupervisionVisitService,
  authenticate: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate);

  router.get("/:attachmentId", async (req, res, next) => {
    try {
      const items = await service.listForSupervisor(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:attachmentId", async (req, res, next) => {
    try {
      const view = await service.create(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        createVisitBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function createSupervisionVisitStudentRouter(
  service: SupervisionVisitService,
  authenticate: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate);

  router.get("/attachments/:attachmentId", async (req, res, next) => {
    try {
      const items = await service.listForStudent(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:visitId/acknowledgement", async (req, res, next) => {
    try {
      const view = await service.acknowledge(
        req.actor!,
        attachmentIdSchema.parse(req.params.visitId),
        acknowledgeVisitBodySchema.parse(req.body ?? {}),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
