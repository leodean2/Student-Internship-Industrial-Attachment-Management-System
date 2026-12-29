import { Router, type RequestHandler } from "express";
import { pageOf } from "../../shared/pagination";
import type { LookupService } from "./lookup.service";
import { directoryQuerySchema, organizationSupervisorQuerySchema } from "./lookup.validation";

type RoleName = "STUDENT" | "UNIVERSITY_SUPERVISOR" | "ORGANIZATION_SUPERVISOR" | "ADMIN";

export function createLookupRouter(
  service: LookupService,
  authenticate: RequestHandler,
  requireRole: (...roles: RoleName[]) => RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate);
  const handle =
    (run: (req: Parameters<RequestHandler>[0]) => Promise<unknown>): RequestHandler =>
    async (req, res, next) => {
      try {
        const result = await run(req);
        res.setHeader("Cache-Control", "no-store");
        res.json(result);
      } catch (error) {
        next(error);
      }
    };

  router.get("/organizations", requireRole("STUDENT", "ADMIN"), handle((req) => service.availableOrganizations(req.actor!)));
  router.get(
    "/termination-reasons",
    requireRole("STUDENT", "ORGANIZATION_SUPERVISOR", "UNIVERSITY_SUPERVISOR", "ADMIN"),
    handle((req) => service.terminationReasons(req.actor!)),
  );
  router.get("/industry-criteria", requireRole("ORGANIZATION_SUPERVISOR"), handle((req) => service.industryCriteria(req.actor!)));

  router.get(
    "/university-supervisors",
    requireRole("ADMIN"),
    handle(async (req) => {
      const query = directoryQuerySchema.parse(req.query);
      return pageOf(await service.universitySupervisors(req.actor!, { ...query, limit: query.limit + 1 }), query.limit, (row) => row.id);
    }),
  );
  router.get(
    "/organization-supervisors",
    requireRole("ADMIN"),
    handle((req) => service.organizationSupervisors(req.actor!, organizationSupervisorQuerySchema.parse(req.query).organizationId)),
  );
  router.get(
    "/students",
    requireRole("ADMIN"),
    handle(async (req) => {
      const query = directoryQuerySchema.parse(req.query);
      return pageOf(await service.students(req.actor!, { ...query, limit: query.limit + 1 }), query.limit, (row) => row.id);
    }),
  );
  return router;
}
