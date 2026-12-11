import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import type { ApplicationService } from "./application.service";
import {
  applicationIdSchema,
  cancelBodySchema,
  createBodySchema,
  emptyBodySchema,
  listMineQuerySchema,
  updateDraftBodySchema,
} from "./application.validation";

/** Student-facing application routes. `requireStudent` is injected, like `authenticate`. */
export function createApplicationRouter(
  service: ApplicationService,
  authenticate: RequestHandler,
  requireStudent: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireStudent);

  router.post("/", async (req, res, next) => {
    try {
      const view = await service.create(req.actor!, createBodySchema.parse(req.body));
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(view);
    } catch (error) {
      next(error);
    }
  });

  // Registered before "/:id" so "mine" is not read as an id.
  router.get("/mine", async (req, res, next) => {
    try {
      const query = listMineQuerySchema.parse(req.query);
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
      const view = await service.getMine(req.actor!, applicationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:id", async (req, res, next) => {
    try {
      const view = await service.updateDraft(
        req.actor!,
        applicationIdSchema.parse(req.params.id),
        updateDraftBodySchema.parse(req.body),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/submit", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const view = await service.submit(req.actor!, applicationIdSchema.parse(req.params.id));
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/acknowledge", async (req, res, next) => {
    try {
      emptyBodySchema.parse(req.body ?? {});
      const view = await service.acknowledge(req.actor!, applicationIdSchema.parse(req.params.id));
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
        cancelBodySchema.parse(req.body ?? {}),
      );
      res.setHeader("Cache-Control", "no-store");
      res.json(view);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
