import { Router, type RequestHandler } from "express";
import { requireRole } from "../auth/auth.middleware";
import type { ReportingScheduleService } from "./reporting-schedule.service";
import { updateBodySchema } from "./reporting-schedule.validation";

export function createReportingScheduleRouter(service: ReportingScheduleService, authenticate: RequestHandler): Router {
  const router = Router();
  router.use(authenticate, requireRole("ADMIN"));

  router.get("/", async (req, res, next) => {
    try {
      const config = await service.get(req.actor!);
      res.setHeader("Cache-Control", "no-store");
      res.json(config);
    } catch (error) {
      next(error);
    }
  });

  router.put("/", async (req, res, next) => {
    try {
      const config = await service.updateOffset(req.actor!, updateBodySchema.parse(req.body));
      res.setHeader("Cache-Control", "no-store");
      res.json(config);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
