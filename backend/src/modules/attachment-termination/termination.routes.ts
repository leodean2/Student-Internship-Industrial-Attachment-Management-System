import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import type { TerminationService } from "./termination.service";
import { adminTerminationListQuerySchema, terminateBodySchema } from "./termination.validation";

export function createTerminationRouter(
  service: TerminationService,
  authenticate: RequestHandler,
  requireParticipant: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireParticipant);

  router.post("/", async (req, res, next) => {
    try {
      const outcome = await service.terminate(req.actor!, terminateBodySchema.parse(req.body));
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(outcome);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export function createTerminationAdminRouter(
  service: TerminationService,
  authenticate: RequestHandler,
  requireAdmin: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);

  router.get("/", async (req, res, next) => {
    try {
      const query = adminTerminationListQuerySchema.parse(req.query);
      const rows = await service.listAdmin(req.actor!, { ...query, limit: query.limit + 1 });
      const { items, nextCursor } = pageOf(rows, query.limit, (row) => row.id);
      res.setHeader("Cache-Control", "no-store");
      res.json({ items, nextCursor });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:attachmentId/clearance", async (req, res, next) => {
    try {
      const view = await service.grantClearance(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
