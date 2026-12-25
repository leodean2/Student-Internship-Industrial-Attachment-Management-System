import { Router, type RequestHandler } from "express";
import type { CorrectionService } from "./correction.service";
import {
  attachmentDatesCorrectionSchema,
  correctionIdSchema,
  organizationCorrectionSchema,
  organizationSupervisorCorrectionSchema,
  profileCorrectionSchema,
} from "./correction.validation";

export function createCorrectionRouter(
  service: CorrectionService,
  authenticate: RequestHandler,
  requireAdmin: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate, requireAdmin);

  const handle =
    (run: (req: Parameters<RequestHandler>[0]) => Promise<unknown>): RequestHandler =>
    async (req, res, next) => {
      try {
        res.setHeader("Cache-Control", "no-store");
        res.json(await run(req));
      } catch (error) {
        next(error);
      }
    };

  router.patch(
    "/students/:profileId/profile",
    handle((req) =>
      service.correctStudentProfile(
        req.actor!,
        correctionIdSchema.parse(req.params.profileId),
        profileCorrectionSchema.parse(req.body),
      ),
    ),
  );
  router.patch(
    "/organizations/:organizationId",
    handle((req) =>
      service.correctOrganizationName(
        req.actor!,
        correctionIdSchema.parse(req.params.organizationId),
        organizationCorrectionSchema.parse(req.body),
      ),
    ),
  );
  router.patch(
    "/attachments/:attachmentId/dates",
    handle((req) =>
      service.correctAttachmentDates(
        req.actor!,
        correctionIdSchema.parse(req.params.attachmentId),
        attachmentDatesCorrectionSchema.parse(req.body),
      ),
    ),
  );
  router.put(
    "/attachments/:attachmentId/organization-supervisor",
    handle((req) =>
      service.reassignOrganizationSupervisor(
        req.actor!,
        correctionIdSchema.parse(req.params.attachmentId),
        organizationSupervisorCorrectionSchema.parse(req.body),
      ),
    ),
  );
  return router;
}
