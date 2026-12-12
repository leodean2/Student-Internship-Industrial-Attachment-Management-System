import { Router, type RequestHandler } from "express";
import { attachmentIdSchema } from "../attachment/attachment.validation";
import { pageOf } from "../../shared/pagination";
import { encodeQueueCursor } from "../weekly-log/weekly-log-review.cursor";
import type { FinalEvaluationAdminService } from "./final-evaluation-admin.service";
import type { FinalEvaluationStudentService } from "./final-evaluation-student.service";
import { adminResultsQuerySchema, reopenSchema } from "./final-evaluation-results.validation";

export function createFinalEvaluationStudentRouter(
  service: FinalEvaluationStudentService,
  authenticate: RequestHandler,
  requireStudent: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireStudent);
  router.get("/:attachmentId", async (req, res, next) => {
    try {
      const view = await service.get(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });
  return router;
}

export function createFinalEvaluationAdminRouter(
  service: FinalEvaluationAdminService,
  authenticate: RequestHandler,
  requireAdmin: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);

  router.get("/", async (req, res, next) => {
    try {
      const query = adminResultsQuerySchema.parse(req.query);
      const rows = await service.list(req.actor!, { ...query, limit: query.limit + 1 });
      res.setHeader("Cache-Control", "no-store");
      res.json(pageOf(rows, query.limit, (row) => encodeQueueCursor(row.finalizedAt!, row.id)));
    } catch (error) {
      next(error);
    }
  });

  router.get("/:attachmentId", async (req, res, next) => {
    try {
      const items = await service.history(req.actor!, attachmentIdSchema.parse(req.params.attachmentId));
      res.setHeader("Cache-Control", "no-store");
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:attachmentId/reopen", async (req, res, next) => {
    try {
      const outcome = await service.reopen(
        req.actor!,
        attachmentIdSchema.parse(req.params.attachmentId),
        reopenSchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(outcome);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
