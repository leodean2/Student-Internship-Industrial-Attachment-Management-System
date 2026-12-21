import { pipeline } from "node:stream/promises";
import { Router, type RequestHandler } from "express";
import type { DocumentAccessService } from "./document-access.service";
import { validateUpload } from "./document.file-validation";
import { contentDisposition } from "./document.http";
import type { DocumentParent } from "./document.repository";
import type { DocumentService } from "./document.service";
import { parseUpload } from "./document.upload";
import { downloadQuerySchema, parentIdSchema, typesQuerySchema, uploadFieldsSchema } from "./document.validation";

export function createDocumentRouter(
  uploads: DocumentService,
  access: DocumentAccessService,
  authenticate: RequestHandler,
  requireStudent: RequestHandler,
  requireReader: RequestHandler,
): Router {
  const router = Router();
  router.use(authenticate);

  // Type catalogue (students only: required for the upload form).
  router.get("/types", requireStudent, async (req, res, next) => {
    try {
      const { category } = typesQuerySchema.parse(req.query);
      res.setHeader("Cache-Control", "no-store");
      res.json({ items: await uploads.listTypes(req.actor!, category) });
    } catch (error) {
      next(error);
    }
  });

  // Download a specific document version (any authorized role).
  router.get("/:documentId/download", requireReader, async (req, res, next) => {
    try {
      const documentId = parentIdSchema.parse(req.params.documentId);
      const { version } = downloadQuerySchema.parse(req.query);
      const file = await access.download(req.actor!, documentId, version);
      res.status(200);
      res.setHeader("Content-Type", file.mimeType);
      res.setHeader("Content-Length", String(file.sizeBytes));
      res.setHeader("Content-Disposition", contentDisposition(file.filename));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-store");
      await pipeline(file.stream, res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      next(error);
    }
  });

  // Per-parent document list, checklist, and upload.
  for (const kind of ["application", "attachment"] as const) {
    const base = `/${kind === "application" ? "applications" : "attachments"}/:parentId`;
    const parentOf = (raw: unknown): DocumentParent => ({ kind, id: parentIdSchema.parse(raw) });

    // List documents (any authorized role).
    router.get(base, requireReader, async (req, res, next) => {
      try {
        res.setHeader("Cache-Control", "no-store");
        res.json({ items: await access.list(req.actor!, parentOf(req.params.parentId)) });
      } catch (error) {
        next(error);
      }
    });

    // Advisory checklist (any authorized role; not audited).
    router.get(`${base}/checklist`, requireReader, async (req, res, next) => {
      try {
        res.setHeader("Cache-Control", "no-store");
        res.json(await access.checklist(req.actor!, parentOf(req.params.parentId)));
      } catch (error) {
        next(error);
      }
    });

    // Upload a new version (students only).
    router.post(base, requireStudent, async (req, res, next) => {
      try {
        const parent = parentOf(req.params.parentId);
        const parsed = await parseUpload(req);
        const fields = uploadFieldsSchema.parse(parsed.fields);
        const file = validateUpload(parsed.file);
        const created = await uploads.upload(req.actor!, parent, { documentTypeId: fields.documentTypeId, file });
        res.setHeader("Cache-Control", "no-store");
        res.status(201).json(created);
      } catch (error) {
        next(error);
      }
    });
  }

  return router;
}
