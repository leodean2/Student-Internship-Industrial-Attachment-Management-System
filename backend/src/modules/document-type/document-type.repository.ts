import type { DocumentCategory, DocumentTypeConfig } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export interface DocumentTypeListQuery {
  category?: DocumentCategory;
  isActive?: boolean;
  limit: number;
  cursor?: string;
}

export interface DocumentTypeRepository {
  list(tx: Tx, query: DocumentTypeListQuery): Promise<DocumentTypeConfig[]>;
  findById(tx: Tx, id: string): Promise<DocumentTypeConfig | null>;
  insert(
    tx: Tx,
    input: {
      category: DocumentCategory;
      code: string;
      name: string;
      isRequired: boolean;
      createdByUserId: string;
    },
  ): Promise<DocumentTypeConfig>;
  update(tx: Tx, id: string, data: { name?: string; isRequired?: boolean }): Promise<boolean>;
  setActive(tx: Tx, id: string, active: boolean): Promise<boolean>;
}

export class PrismaDocumentTypeRepository implements DocumentTypeRepository {
  async list(tx: Tx, query: DocumentTypeListQuery): Promise<DocumentTypeConfig[]> {
    return tx.documentTypeConfig.findMany({
      where: {
        ...(query.category ? { category: query.category } : {}),
        ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      },
      orderBy: [{ category: "asc" }, { code: "asc" }, { id: "asc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
  }

  async findById(tx: Tx, id: string): Promise<DocumentTypeConfig | null> {
    return tx.documentTypeConfig.findUnique({ where: { id } });
  }

  async insert(
    tx: Tx,
    input: {
      category: DocumentCategory;
      code: string;
      name: string;
      isRequired: boolean;
      createdByUserId: string;
    },
  ): Promise<DocumentTypeConfig> {
    return tx.documentTypeConfig.create({ data: { ...input, isActive: true } });
  }

  async update(tx: Tx, id: string, data: { name?: string; isRequired?: boolean }): Promise<boolean> {
    const result = await tx.documentTypeConfig.updateMany({ where: { id }, data });
    return result.count === 1;
  }

  async setActive(tx: Tx, id: string, active: boolean): Promise<boolean> {
    const result = await tx.documentTypeConfig.updateMany({
      where: { id, isActive: !active },
      data: { isActive: active },
    });
    return result.count === 1;
  }
}
