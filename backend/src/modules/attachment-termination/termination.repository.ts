import type { AttachmentStatus, Prisma, TerminationInitiator } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export const TERMINABLE_STATUSES = ["CONFIRMED", "ACTIVE"] as const;

export interface AttachmentForTermination {
  id: string;
  status: AttachmentStatus;
  studentId: string;
  organizationSupervisorId: string;
  universitySupervisorId: string | null;
}

export interface CategoryForTermination {
  id: string;
  isActive: boolean;
  requiresAdminClearanceForReapplication: boolean;
}

export interface TerminationForClearance {
  id: string;
  attachmentId: string;
  reasonCategoryId: string;
  clearanceGrantedAt: Date | null;
  requiresClearance: boolean;
}

const adminInclude = {
  reasonCategory: {
    select: { id: true, code: true, name: true, requiresAdminClearanceForReapplication: true },
  },
  attachment: {
    select: {
      id: true,
      status: true,
      organization: { select: { name: true } },
      student: { select: { id: true, registrationNumber: true, user: { select: { name: true } } } },
    },
  },
} as const;

export type AdminTerminationRecord = Prisma.TerminationRecordGetPayload<{ include: typeof adminInclude }>;

export interface AdminTerminationFilter {
  awaitingClearance?: boolean;
  limit: number;
  cursor?: string;
}

export interface TerminationRepository {
  lockAttachment(tx: Tx, id: string): Promise<AttachmentForTermination | null>;
  lockCategoryForShare(tx: Tx, id: string): Promise<CategoryForTermination | null>;
  insertTermination(
    tx: Tx,
    input: {
      attachmentId: string;
      reasonCategoryId: string;
      initiatedByUserId: string;
      initiatedByType: TerminationInitiator;
      reasonDescription: string;
    },
  ): Promise<{ id: string; terminatedAt: Date }>;
  markEndedEarly(tx: Tx, attachmentId: string): Promise<boolean>;
  lockTermination(tx: Tx, attachmentId: string): Promise<TerminationForClearance | null>;
  grantClearance(tx: Tx, input: { attachmentId: string; adminId: string }): Promise<boolean>;
  findAdminByAttachmentId(tx: Tx, attachmentId: string): Promise<AdminTerminationRecord | null>;
  listAdmin(tx: Tx, filter: AdminTerminationFilter): Promise<AdminTerminationRecord[]>;
}

export class PrismaTerminationRepository implements TerminationRepository {
  async lockAttachment(tx: Tx, id: string): Promise<AttachmentForTermination | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR UPDATE`;
    if (locked.length === 0) return null;
    return tx.attachment.findUnique({
      where: { id },
      select: { id: true, status: true, studentId: true, organizationSupervisorId: true, universitySupervisorId: true },
    });
  }

  async lockCategoryForShare(tx: Tx, id: string): Promise<CategoryForTermination | null> {
    const rows = await tx.$queryRaw<CategoryForTermination[]>`
      SELECT id, "isActive", "requiresAdminClearanceForReapplication"
        FROM termination_reason_categories
       WHERE id = ${id}
         FOR SHARE`;
    return rows[0] ?? null;
  }

  async insertTermination(
    tx: Tx,
    input: {
      attachmentId: string;
      reasonCategoryId: string;
      initiatedByUserId: string;
      initiatedByType: TerminationInitiator;
      reasonDescription: string;
    },
  ): Promise<{ id: string; terminatedAt: Date }> {
    return tx.terminationRecord.create({ data: input, select: { id: true, terminatedAt: true } });
  }

  async markEndedEarly(tx: Tx, attachmentId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachments
         SET "status" = 'ENDED_EARLY',
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${attachmentId} AND "status" IN ('CONFIRMED', 'ACTIVE')
   RETURNING "id"`;
    return rows.length === 1;
  }

  async lockTermination(tx: Tx, attachmentId: string): Promise<TerminationForClearance | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM termination_records WHERE "attachmentId" = ${attachmentId} FOR UPDATE`;
    if (locked.length === 0) return null;
    const row = await tx.terminationRecord.findUnique({
      where: { attachmentId },
      select: {
        id: true,
        attachmentId: true,
        reasonCategoryId: true,
        clearanceGrantedAt: true,
        reasonCategory: { select: { requiresAdminClearanceForReapplication: true } },
      },
    });
    return row
      ? {
          id: row.id,
          attachmentId: row.attachmentId,
          reasonCategoryId: row.reasonCategoryId,
          clearanceGrantedAt: row.clearanceGrantedAt,
          requiresClearance: row.reasonCategory.requiresAdminClearanceForReapplication,
        }
      : null;
  }

  async grantClearance(tx: Tx, input: { attachmentId: string; adminId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE termination_records
         SET "clearanceGrantedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "clearanceGrantedByAdminId" = ${input.adminId}
       WHERE "attachmentId" = ${input.attachmentId} AND "clearanceGrantedAt" IS NULL
   RETURNING "id"`;
    return rows.length === 1;
  }

  async findAdminByAttachmentId(tx: Tx, attachmentId: string): Promise<AdminTerminationRecord | null> {
    return tx.terminationRecord.findUnique({ where: { attachmentId }, include: adminInclude });
  }

  async listAdmin(tx: Tx, filter: AdminTerminationFilter): Promise<AdminTerminationRecord[]> {
    return tx.terminationRecord.findMany({
      where: filter.awaitingClearance
        ? { clearanceGrantedAt: null, reasonCategory: { requiresAdminClearanceForReapplication: true } }
        : {},
      include: adminInclude,
      orderBy: [{ terminatedAt: "desc" }, { id: "desc" }],
      take: filter.limit,
      ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    });
  }
}
