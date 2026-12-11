import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import type { AttachmentService } from "./attachment.service";
import {
  adminAttachmentListQuerySchema,
  assignSupervisorBodySchema,
  attachmentIdSchema,
  studentAttachmentListQuerySchema,
} from "./attachment.validation";

/** ADMIN-only. `requireAdmin` is injected, like `authenticate`. */
export function createAttachmentAdminRouter(
  service: AttachmentService,
  authenticate: RequestHandler,
  requireAdmin: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);

  router.get("/", async (req, res, next) => {
    try {
      const query = adminAttachmentListQuerySchema.parse(req.query);
      const rows = await service.listAdmin(req.actor!, { ...query, limit: query.limit + 1 });
      const { items, nextCursor } = pageOf(rows, query.limit, (row) => row.id);
      res.setHeader("Cache-Control", "no-store");
      res.json({ items, nextCursor });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const view = await service.getAdmin(req.actor!, attachmentIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.put("/:id/university-supervisor", async (req, res, next) => {
    try {
      const view = await service.assignUniversitySupervisor(
        req.actor!,
        attachmentIdSchema.parse(req.params.id),
        assignSupervisorBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/** Student-facing, own attachments only. `requireStudent` is injected. */
export function createAttachmentStudentRouter(
  service: AttachmentService,
  authenticate: RequestHandler,
  requireStudent: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireStudent);

  // Registered before "/:id" so "mine" is not read as an id.
  router.get("/mine", async (req, res, next) => {
    try {
      const query = studentAttachmentListQuerySchema.parse(req.query);
      const rows = await service.listMine(req.actor!, { ...query, limit: query.limit + 1 });
      const { items, nextCursor } = pageOf(rows, query.limit, (row) => row.id);
      res.setHeader("Cache-Control", "no-store");
      res.json({ items, nextCursor });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const view = await service.getMine(req.actor!, attachmentIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
