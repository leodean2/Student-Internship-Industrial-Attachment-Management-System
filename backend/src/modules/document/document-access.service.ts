import type { Readable } from "node:stream";
import type { DocumentCategory } from "@prisma/client";
import type { ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import { recordAdminRead } from "../audit/admin-read";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import { accessRoleFor, buildChecklist, type AccessRole } from "./document-access.policy";
import type { DocumentAccessRepository } from "./document-access.repository";
import type { DocumentParent } from "./document.repository";
import { toDocumentView } from "./document.service";
import type { ObjectStorage } from "./document.storage";

export interface DocumentAccessServiceDeps {
  repo: DocumentAccessRepository;
  storage: Pick<ObjectStorage, "get">;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
}

export interface DownloadedFile {
  stream: Readable;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

const NOT_FOUND = "Not found.";
const CATEGORY: Record<DocumentParent["kind"], DocumentCategory> = {
  application: "APPLICATION_SUPPORTING",
  attachment: "ATTACHMENT_PERIOD",
};

export class DocumentAccessService {
  constructor(private readonly deps: DocumentAccessServiceDeps) {}

  async list(actor: ActorContext, parent: DocumentParent) {
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const role = await this.authorize(tx, actor, parent);
      const documents = await repo.listDocuments(tx, parent);
      if (role === "ADMIN") {
        await recordAdminRead(audit, tx, actor, {
          action: "DOCUMENT_ADMIN_LIST",
          targetType: parent.kind === "application" ? "AttachmentApplication" : "Attachment",
          targetId: parent.id,
          metadata: { documentCount: documents.length },
        });
      }
      return documents.map(toDocumentView);
    });
  }

  async checklist(actor: ActorContext, parent: DocumentParent) {
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      await this.authorize(tx, actor, parent);
      const [types, documents] = await Promise.all([
        repo.listActiveTypes(tx, CATEGORY[parent.kind]),
        repo.listDocuments(tx, parent),
      ]);
      // Checklist is not audited: it exposes no filenames or document content (D55).
      return buildChecklist(
        types,
        documents.map((doc) => ({
          documentTypeId: doc.documentType.id,
          versions: doc.versions.map((v) => ({
            versionNumber: v.versionNumber,
            uploadedAt: v.uploadedAt,
            isCurrent: v.isCurrent,
          })),
        })),
      );
    });
  }

  async download(actor: ActorContext, documentId: string, versionNumber?: number): Promise<DownloadedFile> {
    const { repo, storage, audit, runTx } = this.deps;

    // Authorize and audit inside the transaction; the storage read happens after it commits (D52).
    const version = await runTx(async (tx) => {
      const document = await repo.findDocumentForDownload(tx, documentId);
      if (!document) throw Errors.notFound(NOT_FOUND);

      const parent: DocumentParent = document.attachmentApplicationId
        ? { kind: "application", id: document.attachmentApplicationId }
        : { kind: "attachment", id: document.attachmentId! };

      const role = await this.authorize(tx, actor, parent);

      const chosen =
        versionNumber === undefined
          ? document.versions.find((candidate) => candidate.isCurrent)
          : document.versions.find((candidate) => candidate.versionNumber === versionNumber);
      if (!chosen) throw Errors.notFound(NOT_FOUND);

      if (role === "ADMIN") {
        await recordAdminRead(audit, tx, actor, {
          action: "DOCUMENT_ADMIN_READ",
          targetType: "Document",
          targetId: document.id,
          // Audit contains id, version number, type code and size only. No filename, no hash (D55).
          metadata: {
            versionNumber: chosen.versionNumber,
            typeCode: document.documentType.code,
            sizeBytes: Number(chosen.sizeBytes),
          },
        });
      }
      return chosen;
    });

    const stored = await storage.get(version.storageKey);
    if (!stored) throw Errors.notFound("The file is not available.");
    return {
      stream: stored.body,
      filename: version.originalFilename,
      mimeType: version.mimeType,
      sizeBytes: Number(version.sizeBytes),
    };
  }

  private async authorize(tx: Tx, actor: ActorContext, parent: DocumentParent): Promise<AccessRole> {
    const facts = await this.deps.repo.findParentForAccess(tx, parent);
    const role = facts ? accessRoleFor(actor, facts) : null;
    if (!role) throw Errors.notFound(NOT_FOUND);
    return role;
  }
}
