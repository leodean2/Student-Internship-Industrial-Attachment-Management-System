import type { Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import { PrismaWeeklyLogRepository, type WeeklyLogRepository } from "./weekly-log.repository";
import { decodeQueueCursor } from "./weekly-log-review.cursor";
import type { AdminLogListQuery } from "./weekly-log-admin.validation";

const attachmentSelect = {
  id: true,
  status: true,
  studentId: true,
  startDate: true,
  endDate: true,
  reportingPeriodLengthDays: true,
  organization: { select: { name: true } },
  universitySupervisor: { select: { user: { select: { name: true } } } },
  student: {
    select: {
      registrationNumber: true,
      course: true,
      yearOfStudy: true,
      user: { select: { name: true } },
    },
  },
} as const;

const listSelect = {
  id: true,
  attachmentId: true,
  periodNumber: true,
  status: true,
  orgVerifiedAt: true,
  createdAt: true,
  versions: { select: { versionNumber: true, savedAt: true }, orderBy: { versionNumber: "asc" } },
  attachment: { select: attachmentSelect },
} as const;

export type AdminAttachment = Prisma.AttachmentGetPayload<{ select: typeof attachmentSelect }>;
export type AdminLogRow = Prisma.WeeklyLogGetPayload<{ select: typeof listSelect }>;

export interface WeeklyLogAdminRepository
  extends Pick<WeeklyLogRepository, "getDeadlineOffsetDays" | "findLog" | "listLogs"> {
  findAttachmentForAdmin(tx: Tx, id: string): Promise<AdminAttachment | null>;
  listForAdmin(tx: Tx, query: AdminLogListQuery): Promise<AdminLogRow[]>;
}

export class PrismaWeeklyLogAdminRepository extends PrismaWeeklyLogRepository implements WeeklyLogAdminRepository {
  async findAttachmentForAdmin(tx: Tx, id: string): Promise<AdminAttachment | null> {
    return tx.attachment.findUnique({ where: { id }, select: attachmentSelect });
  }

  async listForAdmin(tx: Tx, query: AdminLogListQuery): Promise<AdminLogRow[]> {
    const after = query.cursor ? decodeQueueCursor(query.cursor) : null;
    return tx.weeklyLog.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.attachmentId ? { attachmentId: query.attachmentId } : {}),
        ...(after
          ? { OR: [{ createdAt: { lt: after.at } }, { createdAt: after.at, id: { lt: after.id } }] }
          : {}),
      },
      select: listSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit,
    });
  }
}
