import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import { encodeQueueCursor } from "../weekly-log/weekly-log-review.cursor";
import type { NotificationInboxService } from "./notification-inbox.service";
import { notificationIdSchema, notificationListQuerySchema } from "./notification.validation";

export function createNotificationRouter(service: NotificationInboxService, authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate);

  router.get("/", async (req, res, next) => {
    try {
      const query = notificationListQuerySchema.parse(req.query);
      const rows = await service.list(req.actor!, { ...query, limit: query.limit + 1 });
      res.setHeader("Cache-Control", "no-store");
      res.json(pageOf(rows, query.limit, (row) => encodeQueueCursor(row.createdAt, row.id)));
    } catch (error) {
      next(error);
    }
  });

  router.get("/unread-count", async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.unreadCount(req.actor!));
    } catch (error) {
      next(error);
    }
  });

  router.post("/read-all", async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.markAllRead(req.actor!));
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/read", async (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      res.json(await service.markRead(req.actor!, notificationIdSchema.parse(req.params.id)));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
