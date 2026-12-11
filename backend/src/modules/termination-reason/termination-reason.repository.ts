import type { TerminationReasonCategory } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export interface TerminationReasonListQuery {
  isActive?: boolean;
  limit: number;
  cursor?: string;
}

export interface TerminationReasonRepository {
  list(tx: Tx, query: TerminationReasonListQuery): Promise<TerminationReasonCategory[]>;
  findById(tx: Tx, id: string): Promise<TerminationReasonCategory | null>;
  lockById(tx: Tx, id: string): Promise<TerminationReasonCategory | null>;
  hasTerminationRecords(tx: Tx, id: string): Promise<boolean>;
  insert(
    tx: Tx,
    input: {
      code: string;
      name: string;
      requiresAdminClearanceForReapplication: boolean;
      createdByUserId: string;
    },
  ): Promise<TerminationReasonCategory>;
  update(
    tx: Tx,
    id: string,
    data: { name?: string; requiresAdminClearanceForReapplication?: boolean },
  ): Promise<boolean>;
  setActive(tx: Tx, id: string, active: boolean): Promise<boolean>;
}

export class PrismaTerminationReasonRepository implements TerminationReasonRepository {
  async list(tx: Tx, query: TerminationReasonListQuery): Promise<TerminationReasonCategory[]> {
    return tx.terminationReasonCategory.findMany({
      where: query.isActive === undefined ? {} : { isActive: query.isActive },
      orderBy: [{ code: "asc" }, { id: "asc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
  }

  async findById(tx: Tx, id: string): Promise<TerminationReasonCategory | null> {
    return tx.terminationReasonCategory.findUnique({ where: { id } });
  }

  async lockById(tx: Tx, id: string): Promise<TerminationReasonCategory | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM termination_reason_categories WHERE "id" = ${id} FOR UPDATE`;
    return rows.length === 0 ? null : this.findById(tx, id);
  }

  async hasTerminationRecords(tx: Tx, id: string): Promise<boolean> {
    return (await tx.terminationRecord.count({ where: { reasonCategoryId: id } })) > 0;
  }

  async insert(
    tx: Tx,
    input: {
      code: string;
      name: string;
      requiresAdminClearanceForReapplication: boolean;
      createdByUserId: string;
    },
  ): Promise<TerminationReasonCategory> {
    return tx.terminationReasonCategory.create({ data: { ...input, isActive: true } });
  }

  async update(
    tx: Tx,
    id: string,
    data: { name?: string; requiresAdminClearanceForReapplication?: boolean },
  ): Promise<boolean> {
    const result = await tx.terminationReasonCategory.updateMany({ where: { id }, data });
    return result.count === 1;
  }

  async setActive(tx: Tx, id: string, active: boolean): Promise<boolean> {
    const result = await tx.terminationReasonCategory.updateMany({
      where: { id, isActive: !active },
      data: { isActive: active },
    });
    return result.count === 1;
  }
}
