import type { Tx } from "../../infrastructure/transaction";
import { decodeQueueCursor } from "../weekly-log/weekly-log-review.cursor";

export interface NewNotification {
  recipientUserId: string;
  type: string;
  title: string;
  message: string;
  relatedEntityType: string;
  relatedEntityId: string;
  dedupeKey: string | null;
}

export interface NotificationRecord {
  id: string;
  type: string;
  title: string;
  message: string;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  readAt: Date | null;
  createdAt: Date;
}

export interface AttachmentParties {
  studentUserId: string;
  universitySupervisorUserId: string | null;
  organizationSupervisorUserId: string;
}

export type MarkReadResult = "UPDATED" | "ALREADY_READ" | "NOT_FOUND";

export interface NotificationRepository {
  insertMany(tx: Tx, rows: readonly NewNotification[]): Promise<number>;
  filterActiveUserIds(tx: Tx, userIds: readonly string[]): Promise<string[]>;
  list(tx: Tx, userId: string, query: { limit: number; unread?: boolean; cursor?: string }): Promise<NotificationRecord[]>;
  countUnread(tx: Tx, userId: string): Promise<number>;
  markRead(tx: Tx, userId: string, id: string): Promise<MarkReadResult>;
  markAllRead(tx: Tx, userId: string): Promise<number>;
  findStudentUserId(tx: Tx, studentId: string): Promise<string | null>;
  findAttachmentParties(tx: Tx, attachmentId: string): Promise<AttachmentParties | null>;
  findActiveOrganizationSupervisorUserIds(tx: Tx, organizationId: string): Promise<string[]>;
  findActiveAdminUserIds(tx: Tx): Promise<string[]>;
}

const recordSelect = {
  id: true,
  type: true,
  title: true,
  message: true,
  relatedEntityType: true,
  relatedEntityId: true,
  readAt: true,
  createdAt: true,
} as const;

export class PrismaNotificationRepository implements NotificationRepository {
  async insertMany(tx: Tx, rows: readonly NewNotification[]): Promise<number> {
    if (rows.length === 0) return 0;
    const result = await tx.notification.createMany({ data: [...rows], skipDuplicates: true });
    return result.count;
  }

  async filterActiveUserIds(tx: Tx, userIds: readonly string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const ids = [...userIds];
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM users WHERE "id" = ANY(${ids}::text[]) AND "status" = 'ACTIVE'`;
    return rows.map((row) => row.id);
  }

  async list(tx: Tx, userId: string, query: { limit: number; unread?: boolean; cursor?: string }) {
    const after = query.cursor ? decodeQueueCursor(query.cursor) : null;
    return tx.notification.findMany({
      where: {
        recipientUserId: userId,
        ...(query.unread ? { readAt: null } : {}),
        ...(after
          ? { OR: [{ createdAt: { lt: after.at } }, { createdAt: after.at, id: { lt: after.id } }] }
          : {}),
      },
      select: recordSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit,
    });
  }

  async countUnread(tx: Tx, userId: string): Promise<number> {
    return tx.notification.count({ where: { recipientUserId: userId, readAt: null } });
  }

  async markRead(tx: Tx, userId: string, id: string): Promise<MarkReadResult> {
    const updated = await tx.$queryRaw<{ id: string }[]>`
      UPDATE notifications
         SET "readAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${id} AND "recipientUserId" = ${userId} AND "readAt" IS NULL
   RETURNING "id"`;
    if (updated.length === 1) return "UPDATED";
    const exists = await tx.notification.count({ where: { id, recipientUserId: userId } });
    return exists > 0 ? "ALREADY_READ" : "NOT_FOUND";
  }

  async markAllRead(tx: Tx, userId: string): Promise<number> {
    const updated = await tx.$queryRaw<{ id: string }[]>`
      UPDATE notifications
         SET "readAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "recipientUserId" = ${userId} AND "readAt" IS NULL
   RETURNING "id"`;
    return updated.length;
  }

  async findStudentUserId(tx: Tx, studentId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ userId: string }[]>`
      SELECT "userId" FROM student_profiles WHERE "id" = ${studentId}`;
    return rows[0]?.userId ?? null;
  }

  async findAttachmentParties(tx: Tx, attachmentId: string): Promise<AttachmentParties | null> {
    const rows = await tx.$queryRaw<AttachmentParties[]>`
      SELECT sp."userId" AS "studentUserId",
             up."userId" AS "universitySupervisorUserId",
             op."userId" AS "organizationSupervisorUserId"
        FROM attachments a
        JOIN student_profiles sp ON sp."id" = a."studentId"
        LEFT JOIN university_supervisor_profiles up ON up."id" = a."universitySupervisorId"
        JOIN organization_supervisor_profiles op ON op."id" = a."organizationSupervisorId"
       WHERE a."id" = ${attachmentId}`;
    return rows[0] ?? null;
  }

  async findActiveOrganizationSupervisorUserIds(tx: Tx, organizationId: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT u."id"
        FROM organization_supervisor_profiles p
        JOIN users u ON u."id" = p."userId"
       WHERE p."organizationId" = ${organizationId} AND u."status" = 'ACTIVE'`;
    return rows.map((row) => row.id);
  }

  async findActiveAdminUserIds(tx: Tx): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT u."id"
        FROM users u
        JOIN user_roles ur ON ur."userId" = u."id"
       WHERE ur."role" = 'ADMIN' AND u."status" = 'ACTIVE'`;
    return rows.map((row) => row.id);
  }
}
