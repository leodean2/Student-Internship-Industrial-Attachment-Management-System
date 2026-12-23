import { Router, type RequestHandler } from "express";
import { requireRole } from "../auth/auth.middleware";
import type { ActorContext } from "../auth/actor-context";

export interface DashboardRouteService {
  student(actor: ActorContext): Promise<unknown>;
  university(actor: ActorContext): Promise<unknown>;
  organization(actor: ActorContext): Promise<unknown>;
  admin(actor: ActorContext): Promise<unknown>;
}

export function createDashboardRouter(
  service: DashboardRouteService,
  authenticate: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate);

  router.get("/student", requireRole("STUDENT"), async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.student(req.actor!));
    } catch (error) {
      next(error);
    }
  });

  router.get("/university", requireRole("UNIVERSITY_SUPERVISOR"), async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.university(req.actor!));
    } catch (error) {
      next(error);
    }
  });

  router.get("/organization", requireRole("ORGANIZATION_SUPERVISOR"), async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.organization(req.actor!));
    } catch (error) {
      next(error);
    }
  });

  router.get("/admin", requireRole("ADMIN"), async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.admin(req.actor!));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
