import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import { requireRole } from "../auth/auth.middleware";
import type { OrganizationService } from "./organization.service";
import {
  createBodySchema,
  emptyBodySchema,
  listQuerySchema,
  organizationIdSchema,
  rejectBodySchema,
  suspendBodySchema,
} from "./organization.validation";

export function createOrganizationRouter(service: OrganizationService, authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate, requireRole("ADMIN"));

  router.post("/", async (req, res, next) => {
    try {
      const org = await service.create(req.actor!, createBodySchema.parse(req.body));
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(org);
    } catch (error) {
      next(error);
    }
  });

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
      const org = await service.get(req.actor!, organizationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(org);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/approve", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const outcome = await service.approve(req.actor!, organizationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(outcome);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/reject", async (req, res, next) => {
    try {
      const outcome = await service.reject(
        req.actor!,
        organizationIdSchema.parse(req.params.id),
        rejectBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(outcome);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/activate", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const outcome = await service.activate(req.actor!, organizationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(outcome);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/suspend", async (req, res, next) => {
    try {
      const outcome = await service.suspend(
        req.actor!,
        organizationIdSchema.parse(req.params.id),
        suspendBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(outcome);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/reinstate", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const outcome = await service.reinstate(req.actor!, organizationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(outcome);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
