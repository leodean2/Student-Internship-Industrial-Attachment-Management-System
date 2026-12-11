import { Router, type RequestHandler } from "express";
import { requireRole } from "../auth/auth.middleware";
import { pageOf } from "../../shared/pagination";
import type { TerminationReasonService } from "./termination-reason.service";
import { createBodySchema, idSchema, listQuerySchema, updateBodySchema } from "./termination-reason.validation";

export function createTerminationReasonRouter(service: TerminationReasonService, authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate, requireRole("ADMIN"));

  router.get("/", async (req, res, next) => {
    try {
      const query = listQuerySchema.parse(req.query);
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
      const row = await service.get(req.actor!, idSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(row);
    } catch (error) {
      next(error);
    }
  });

  router.post("/", async (req, res, next) => {
    try {
      const row = await service.create(req.actor!, createBodySchema.parse(req.body));
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(row);
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:id", async (req, res, next) => {
    try {
      const row = await service.update(req.actor!, idSchema.parse(req.params.id), updateBodySchema.parse(req.body));
      res.setHeader("Cache-Control", "no-store");
      res.json(row);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/deactivate", async (req, res, next) => {
    try {
      const row = await service.deactivate(req.actor!, idSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(row);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/reactivate", async (req, res, next) => {
    try {
      const row = await service.reactivate(req.actor!, idSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(row);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
