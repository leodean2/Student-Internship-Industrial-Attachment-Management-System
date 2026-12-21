import type { Tx } from "../../infrastructure/transaction";
import { PrismaDocumentRepository, type DocumentParent, type DocumentRepository } from "./document.repository";

export interface ParentAccessFacts {
  kind: "application" | "attachment";
  id: string;
  studentId: string;
  status: string;
  claimedBySupervisorId: string | null;
  universitySupervisorId: string | null;
  organizationSupervisorId: string | null;
}

export interface DownloadableVersion {
  versionNumber: number;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: bigint;
  isCurrent: boolean;
}

export interface DocumentForDownload {
  id: string;
  attachmentApplicationId: string | null;
  attachmentId: string | null;
  documentType: { code: string };
  versions: DownloadableVersion[];
}

export interface DocumentAccessRepository extends Pick<DocumentRepository, "listDocuments" | "listActiveTypes"> {
  findParentForAccess(tx: Tx, parent: DocumentParent): Promise<ParentAccessFacts | null>;
  findDocumentForDownload(tx: Tx, documentId: string): Promise<DocumentForDownload | null>;
}

export class PrismaDocumentAccessRepository extends PrismaDocumentRepository implements DocumentAccessRepository {
  async findParentForAccess(tx: Tx, parent: DocumentParent): Promise<ParentAccessFacts | null> {
    if (parent.kind === "application") {
      const row = await tx.attachmentApplication.findUnique({
        where: { id: parent.id },
        select: { id: true, studentId: true, status: true, claimedBySupervisorId: true },
      });
      return row
        ? {
            kind: "application",
            id: row.id,
            studentId: row.studentId,
            status: row.status,
            claimedBySupervisorId: row.claimedBySupervisorId,
            universitySupervisorId: null,
            organizationSupervisorId: null,
          }
        : null;
    }
    const row = await tx.attachment.findUnique({
      where: { id: parent.id },
      select: {
        id: true,
        studentId: true,
        status: true,
        universitySupervisorId: true,
        organizationSupervisorId: true,
      },
    });
    return row
      ? {
          kind: "attachment",
          id: row.id,
          studentId: row.studentId,
          status: row.status,
          claimedBySupervisorId: null,
          universitySupervisorId: row.universitySupervisorId,
          organizationSupervisorId: row.organizationSupervisorId,
        }
      : null;
  }

  async findDocumentForDownload(tx: Tx, documentId: string): Promise<DocumentForDownload | null> {
    return tx.document.findUnique({
      where: { id: documentId },
      select: {
        id: true,
        attachmentApplicationId: true,
        attachmentId: true,
        documentType: { select: { code: true } },
        versions: {
          select: {
            versionNumber: true,
            storageKey: true,
            originalFilename: true,
            mimeType: true,
            sizeBytes: true,
            isCurrent: true,
          },
          orderBy: { versionNumber: "asc" },
        },
      },
    });
  }
}
