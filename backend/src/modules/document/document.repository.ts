import type { DocumentCategory, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export type DocumentParent = { kind: "application"; id: string } | { kind: "attachment"; id: string };

export interface ParentForDocument {
  id: string;
  studentId: string;
  status: string;
}

export interface DocumentTypeRow {
  id: string;
  category: DocumentCategory;
  code: string;
  name: string;
  isRequired: boolean;
  isActive: boolean;
}

const documentInclude = {
  documentType: { select: { id: true, code: true, name: true, isRequired: true } },
  versions: { orderBy: { versionNumber: "asc" } },
} as const;
export type DocumentRecord = Prisma.DocumentGetPayload<{ include: typeof documentInclude }>;

export interface DocumentRepository {
  findParent(tx: Tx, parent: DocumentParent): Promise<ParentForDocument | null>;
  lockParentForShare(tx: Tx, parent: DocumentParent): Promise<ParentForDocument | null>;
  findType(tx: Tx, id: string): Promise<DocumentTypeRow | null>;
  lockTypeForShare(tx: Tx, id: string): Promise<DocumentTypeRow | null>;
  listActiveTypes(tx: Tx, category: DocumentCategory): Promise<DocumentTypeRow[]>;
  ensureDocument(tx: Tx, parent: DocumentParent, typeId: string): Promise<void>;
  lockDocument(tx: Tx, parent: DocumentParent, typeId: string): Promise<{ id: string } | null>;
  nextVersionNumber(tx: Tx, documentId: string): Promise<number>;
  retireCurrentVersion(tx: Tx, documentId: string): Promise<void>;
  insertVersion(
    tx: Tx,
    input: {
      documentId: string;
      versionNumber: number;
      storageKey: string;
      originalFilename: string;
      mimeType: string;
      sizeBytes: number;
      sha256: string;
      uploadedByUserId: string;
    },
  ): Promise<void>;
  findDocument(tx: Tx, documentId: string): Promise<DocumentRecord | null>;
  listDocuments(tx: Tx, parent: DocumentParent): Promise<DocumentRecord[]>;
}

const typeSelect = { id: true, category: true, code: true, name: true, isRequired: true, isActive: true } as const;

export class PrismaDocumentRepository implements DocumentRepository {
  async findParent(tx: Tx, parent: DocumentParent): Promise<ParentForDocument | null> {
    if (parent.kind === "application") {
      return tx.attachmentApplication.findUnique({
        where: { id: parent.id },
        select: { id: true, studentId: true, status: true },
      });
    }
    return tx.attachment.findUnique({ where: { id: parent.id }, select: { id: true, studentId: true, status: true } });
  }

  async lockParentForShare(tx: Tx, parent: DocumentParent): Promise<ParentForDocument | null> {
    const locked =
      parent.kind === "application"
        ? await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM attachment_applications WHERE "id" = ${parent.id} FOR SHARE`
        : await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM attachments WHERE "id" = ${parent.id} FOR SHARE`;
    return locked.length === 0 ? null : this.findParent(tx, parent);
  }

  async findType(tx: Tx, id: string): Promise<DocumentTypeRow | null> {
    return tx.documentTypeConfig.findUnique({ where: { id }, select: typeSelect });
  }

  async lockTypeForShare(tx: Tx, id: string): Promise<DocumentTypeRow | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM document_type_configs WHERE "id" = ${id} FOR SHARE`;
    return locked.length === 0 ? null : this.findType(tx, id);
  }

  async listActiveTypes(tx: Tx, category: DocumentCategory): Promise<DocumentTypeRow[]> {
    return tx.documentTypeConfig.findMany({
      where: { category, isActive: true },
      select: typeSelect,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  async ensureDocument(tx: Tx, parent: DocumentParent, typeId: string): Promise<void> {
    if (parent.kind === "application") {
      await tx.$executeRaw`
        INSERT INTO documents ("id", "attachmentApplicationId", "documentTypeId", "createdAt")
        VALUES (gen_random_uuid()::text, ${parent.id}, ${typeId}, (clock_timestamp() AT TIME ZONE 'UTC'))
        ON CONFLICT ("attachmentApplicationId", "documentTypeId") WHERE "attachmentApplicationId" IS NOT NULL
        DO NOTHING`;
      return;
    }
    await tx.$executeRaw`
      INSERT INTO documents ("id", "attachmentId", "documentTypeId", "createdAt")
      VALUES (gen_random_uuid()::text, ${parent.id}, ${typeId}, (clock_timestamp() AT TIME ZONE 'UTC'))
      ON CONFLICT ("attachmentId", "documentTypeId") WHERE "attachmentId" IS NOT NULL
      DO NOTHING`;
  }

  async lockDocument(tx: Tx, parent: DocumentParent, typeId: string): Promise<{ id: string } | null> {
    const rows =
      parent.kind === "application"
        ? await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM documents
             WHERE "attachmentApplicationId" = ${parent.id} AND "documentTypeId" = ${typeId} FOR UPDATE`
        : await tx.$queryRaw<{ id: string }[]>`
            SELECT "id" FROM documents
             WHERE "attachmentId" = ${parent.id} AND "documentTypeId" = ${typeId} FOR UPDATE`;
    return rows[0] ?? null;
  }

  async nextVersionNumber(tx: Tx, documentId: string): Promise<number> {
    const rows = await tx.$queryRaw<{ next: number }[]>`
      SELECT (COALESCE(MAX("versionNumber"), 0) + 1)::int AS next
        FROM document_versions WHERE "documentId" = ${documentId}`;
    return rows[0]!.next;
  }

  async retireCurrentVersion(tx: Tx, documentId: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE document_versions SET "isCurrent" = false
       WHERE "documentId" = ${documentId} AND "isCurrent" = true`;
  }

  async insertVersion(
    tx: Tx,
    input: {
      documentId: string;
      versionNumber: number;
      storageKey: string;
      originalFilename: string;
      mimeType: string;
      sizeBytes: number;
      sha256: string;
      uploadedByUserId: string;
    },
  ): Promise<void> {
    await tx.documentVersion.create({
      data: { ...input, sizeBytes: BigInt(input.sizeBytes), isCurrent: true },
    });
  }

  async findDocument(tx: Tx, documentId: string): Promise<DocumentRecord | null> {
    return tx.document.findUnique({ where: { id: documentId }, include: documentInclude });
  }

  async listDocuments(tx: Tx, parent: DocumentParent): Promise<DocumentRecord[]> {
    return tx.document.findMany({
      where: parent.kind === "application" ? { attachmentApplicationId: parent.id } : { attachmentId: parent.id },
      include: documentInclude,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }
}
