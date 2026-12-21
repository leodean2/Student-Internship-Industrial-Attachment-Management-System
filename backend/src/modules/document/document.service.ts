import { randomUUID } from "node:crypto";
import type { DocumentCategory } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { ValidatedFile } from "./document.file-validation";
import type {
  DocumentParent,
  DocumentRecord,
  DocumentRepository,
  DocumentTypeRow,
  ParentForDocument,
} from "./document.repository";
import type { ObjectStorage } from "./document.storage";

export interface DocumentServiceDeps {
  repo: DocumentRepository;
  storage: ObjectStorage;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  newStorageKey?: () => string;
}

const RULES = {
  application: {
    statuses: ["ADMIN_CREATED", "DRAFT", "SUBMITTED", "UNDER_REVIEW"],
    category: "APPLICATION_SUPPORTING",
    label: "application",
  },
  attachment: {
    statuses: ["ACTIVE", "COMPLETION_PENDING"],
    category: "ATTACHMENT_PERIOD",
    label: "attachment",
  },
} as const;

const NOT_FOUND = "Not found.";

export function toDocumentView(record: DocumentRecord) {
  const versions = record.versions.map((version) => ({
    versionNumber: version.versionNumber,
    originalFilename: version.originalFilename,
    mimeType: version.mimeType,
    sizeBytes: version.sizeBytes.toString(),
    uploadedAt: version.uploadedAt,
    isCurrent: version.isCurrent,
  }));
  return {
    id: record.id,
    documentType: record.documentType,
    createdAt: record.createdAt,
    currentVersion: versions.find((version) => version.isCurrent) ?? null,
    versions,
  };
}
export type DocumentView = ReturnType<typeof toDocumentView>;

export class DocumentService {
  private readonly newStorageKey: () => string;

  constructor(private readonly deps: DocumentServiceDeps) {
    this.newStorageKey = deps.newStorageKey ?? (() => `documents/${randomUUID()}`);
  }

  async listTypes(actor: ActorContext, category: DocumentCategory) {
    this.studentIdOf(actor);
    return this.deps.runTx((tx) => this.deps.repo.listActiveTypes(tx, category));
  }

  async list(actor: ActorContext, parent: DocumentParent): Promise<DocumentView[]> {
    const studentId = this.studentIdOf(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      this.requireOwned(studentId, await repo.findParent(tx, parent));
      return (await repo.listDocuments(tx, parent)).map(toDocumentView);
    });
  }

  async upload(
    actor: ActorContext,
    parent: DocumentParent,
    input: { documentTypeId: string; file: ValidatedFile },
  ): Promise<DocumentView> {
    const studentId = this.studentIdOf(actor);
    const { repo, storage, audit, runTx } = this.deps;
    const rules = RULES[parent.kind];
    if (input.file.sizeBytes !== input.file.buffer.length) {
      throw Errors.validation([{ path: "file", message: "The file size is inconsistent." }]);
    }

    await runTx(async (tx) => {
      const found = this.requireOwned(studentId, await repo.findParent(tx, parent));
      this.requireWindow(parent, found);
      this.requireType(await repo.findType(tx, input.documentTypeId), rules.category);
    });

    const storageKey = this.newStorageKey();
    await storage.put(storageKey, input.file.buffer, { contentType: input.file.mimeType });

    try {
      return await runTx(async (tx) => {
        const found = this.requireOwned(studentId, await repo.lockParentForShare(tx, parent));
        this.requireWindow(parent, found);
        const type = this.requireType(await repo.lockTypeForShare(tx, input.documentTypeId), rules.category);

        await repo.ensureDocument(tx, parent, type.id);
        const document = await repo.lockDocument(tx, parent, type.id);
        if (!document) throw new Error("A document disappeared right after it was created.");

        const versionNumber = await repo.nextVersionNumber(tx, document.id);
        await repo.retireCurrentVersion(tx, document.id);
        await repo.insertVersion(tx, {
          documentId: document.id,
          versionNumber,
          storageKey,
          originalFilename: input.file.originalFilename,
          mimeType: input.file.mimeType,
          sizeBytes: input.file.sizeBytes,
          sha256: input.file.sha256,
          uploadedByUserId: actor.userId,
        });
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "DOCUMENT_UPLOADED",
          targetType: "Document",
          targetId: document.id,
          metadata: { versionNumber, typeCode: type.code, sizeBytes: input.file.sizeBytes },
        });

        const saved = await repo.findDocument(tx, document.id);
        if (!saved) throw new Error("A document disappeared right after it was saved.");
        return toDocumentView(saved);
      });
    } catch (error) {
      try {
        await storage.delete(storageKey);
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          "The document upload failed and its stored object could not be cleaned up.",
        );
      }
      throw error;
    }
  }

  private requireOwned(studentId: string, parent: ParentForDocument | null): ParentForDocument {
    if (!parent || parent.studentId !== studentId) throw Errors.notFound(NOT_FOUND);
    return parent;
  }

  private requireWindow(parent: DocumentParent, found: ParentForDocument): void {
    const rules = RULES[parent.kind];
    if (!(rules.statuses as readonly string[]).includes(found.status)) {
      throw Errors.conflict(`Documents cannot be uploaded while the ${rules.label} is ${found.status}.`);
    }
  }

  private requireType(type: DocumentTypeRow | null, category: DocumentCategory): DocumentTypeRow {
    if (!type || !type.isActive || type.category !== category) {
      throw Errors.validation([{ path: "documentTypeId", message: "Unknown or inactive document type." }]);
    }
    return type;
  }

  private studentIdOf(actor: ActorContext): string {
    const studentId = actor.profileIds.student;
    if (!hasRole(actor, "STUDENT") || !studentId) throw Errors.forbidden();
    return studentId;
  }
}
