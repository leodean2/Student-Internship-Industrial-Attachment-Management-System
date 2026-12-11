import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import type { ApplicationOrgService } from "./application-org.service";
import { acceptBodySchema, declineBodySchema, orgListQuerySchema } from "./application-org.validation";
import { applicationIdSchema, emptyBodySchema } from "./application.validation";

export function createApplicationOrgRouter(
  service: ApplicationOrgService,
  authenticate: RequestHandler,
  requireOrgSupervisor: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireOrgSupervisor);

  router.get("/", async (req, res, next) => {
    try {
      const query = orgListQuerySchema.parse(req.query);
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

  router.post("/:id/claim", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const view = await service.claim(req.actor!, applicationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/accept", async (req, res, next) => {
    try {
      const view = await service.accept(
        req.actor!,
        applicationIdSchema.parse(req.params.id),
        acceptBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/decline", async (req, res, next) => {
    try {
      const view = await service.decline(
        req.actor!,
        applicationIdSchema.parse(req.params.id),
        declineBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
