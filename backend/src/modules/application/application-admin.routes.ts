import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import type { ApplicationAdminService } from "./application-admin.service";
import {
  adminCancelBodySchema,
  adminCreateBodySchema,
  adminListQuerySchema,
  adminRejectBodySchema,
} from "./application-admin.validation";
import { applicationIdSchema, emptyBodySchema } from "./application.validation";

export function createApplicationAdminRouter(
  service: ApplicationAdminService,
  authenticate: RequestHandler,
  requireAdmin: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);

  router.post("/", async (req, res, next) => {
    try {
      const view = await service.create(req.actor!, adminCreateBodySchema.parse(req.body));
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(view);
    } catch (error) {
      next(error);
    }
  });

  router.get("/", async (req, res, next) => {
    try {
      const query = adminListQuerySchema.parse(req.query);
      const rows = await service.list(req.actor!, { ...query, limit: query.limit + 1 });
      const { items, nextCursor } = pageOf(rows, query.limit, (row) => row.id);
      res.setHeader("Cache-Control", "no-store");
      res.json({ items, nextCursor });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const view = await service.get(req.actor!, applicationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/approve", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const view = await service.approve(req.actor!, applicationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/reject", async (req, res, next) => {
    try {
      const view = await service.reject(
        req.actor!,
        applicationIdSchema.parse(req.params.id),
        adminRejectBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/cancel", async (req, res, next) => {
    try {
      const view = await service.cancel(
        req.actor!,
        applicationIdSchema.parse(req.params.id),
        adminCancelBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
