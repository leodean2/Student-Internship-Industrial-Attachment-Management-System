import type { AttachmentStatus, Prisma, WeeklyLogStatus } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export interface AttachmentForLogs {
  id: string;
  status: AttachmentStatus;
  studentId: string;
  startDate: Date;
  endDate: Date;
  reportingPeriodLengthDays: number;
}

export interface LogContent {
  activities: string;
  skillsLearned: string | null;
  challenges: string | null;
  reflection: string | null;
}

const logInclude = { versions: { orderBy: { versionNumber: "asc" } } } as const;
export type WeeklyLogRecord = Prisma.WeeklyLogGetPayload<{ include: typeof logInclude }>;

export interface WeeklyLogRepository {
  findAttachment(tx: Tx, id: string): Promise<AttachmentForLogs | null>;
  lockAttachmentForShare(tx: Tx, id: string): Promise<AttachmentForLogs | null>;
  getDeadlineOffsetDays(tx: Tx): Promise<number | null>;
  ensureDraft(tx: Tx, input: { attachmentId: string; periodNumber: number; content: LogContent }): Promise<boolean>;
  lockLog(tx: Tx, attachmentId: string, periodNumber: number): Promise<WeeklyLogRecord | null>;
  findLog(tx: Tx, attachmentId: string, periodNumber: number): Promise<WeeklyLogRecord | null>;
  listLogs(tx: Tx, attachmentId: string): Promise<WeeklyLogRecord[]>;
  updateContent(tx: Tx, input: { id: string; content: LogContent }): Promise<boolean>;
  insertVersion(tx: Tx, logId: string): Promise<number>;
  markSubmitted(tx: Tx, input: { id: string; fromStatus: WeeklyLogStatus }): Promise<boolean>;
}

const attachmentSelect = {
  id: true,
  status: true,
  studentId: true,
  startDate: true,
  endDate: true,
  reportingPeriodLengthDays: true,
} as const;

export class PrismaWeeklyLogRepository implements WeeklyLogRepository {
  async findAttachment(tx: Tx, id: string): Promise<AttachmentForLogs | null> {
    return tx.attachment.findUnique({ where: { id }, select: attachmentSelect });
  }

  async lockAttachmentForShare(tx: Tx, id: string): Promise<AttachmentForLogs | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR SHARE`;
    return locked.length === 0 ? null : this.findAttachment(tx, id);
  }

  async getDeadlineOffsetDays(tx: Tx): Promise<number | null> {
    const config = await tx.reportingScheduleConfig.findUnique({
      where: { id: 1 },
      select: { submissionDeadlineOffsetDays: true },
    });
    return config?.submissionDeadlineOffsetDays ?? null;
  }

  async ensureDraft(
    tx: Tx,
    input: { attachmentId: string; periodNumber: number; content: LogContent },
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO weekly_logs (id, "attachmentId", "periodNumber", activities, "skillsLearned", challenges,
                               reflection, status, "createdAt", "updatedAt")
      VALUES (gen_random_uuid()::text, ${input.attachmentId}, ${input.periodNumber}, ${input.content.activities},
              ${input.content.skillsLearned}::text, ${input.content.challenges}::text, ${input.content.reflection}::text,
              'DRAFT', (clock_timestamp() AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC'))
      ON CONFLICT ("attachmentId", "periodNumber") DO NOTHING
      RETURNING id`;
    return rows.length === 1;
  }

  async lockLog(tx: Tx, attachmentId: string, periodNumber: number): Promise<WeeklyLogRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM weekly_logs
       WHERE "attachmentId" = ${attachmentId} AND "periodNumber" = ${periodNumber}
         FOR UPDATE`;
    return locked.length === 0 ? null : this.findLog(tx, attachmentId, periodNumber);
  }

  async findLog(tx: Tx, attachmentId: string, periodNumber: number): Promise<WeeklyLogRecord | null> {
    return tx.weeklyLog.findUnique({
      where: { attachmentId_periodNumber: { attachmentId, periodNumber } },
      include: logInclude,
    });
  }

  async listLogs(tx: Tx, attachmentId: string): Promise<WeeklyLogRecord[]> {
    return tx.weeklyLog.findMany({ where: { attachmentId }, include: logInclude, orderBy: { periodNumber: "asc" } });
  }

  async updateContent(tx: Tx, input: { id: string; content: LogContent }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE weekly_logs
         SET activities = ${input.content.activities},
             "skillsLearned" = ${input.content.skillsLearned}::text,
             challenges = ${input.content.challenges}::text,
             reflection = ${input.content.reflection}::text,
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE id = ${input.id} AND status IN ('DRAFT', 'NEEDS_REVISION')
   RETURNING id`;
    return rows.length === 1;
  }

  async insertVersion(tx: Tx, logId: string): Promise<number> {
    const rows = await tx.$queryRaw<{ versionNumber: number }[]>`
      INSERT INTO weekly_log_versions (id, "weeklyLogId", "versionNumber", activities, "skillsLearned", challenges,
                                       reflection, "savedAt")
      SELECT gen_random_uuid()::text, l.id,
             COALESCE((SELECT max(v."versionNumber") FROM weekly_log_versions v WHERE v."weeklyLogId" = l.id), 0) + 1,
             l.activities, l."skillsLearned", l.challenges, l.reflection,
             (clock_timestamp() AT TIME ZONE 'UTC')
        FROM weekly_logs l
       WHERE l.id = ${logId}
   RETURNING "versionNumber"`;
    const row = rows[0];
    if (!row) throw new Error("Weekly log version insert returned no row.");
    return row.versionNumber;
  }

  async markSubmitted(tx: Tx, input: { id: string; fromStatus: WeeklyLogStatus }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE weekly_logs
         SET status = 'SUBMITTED',
             "reviewedById" = NULL,
             "orgVerifiedAt" = NULL,
             "orgVerifiedBy" = NULL,
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE id = ${input.id}
         AND status = ${input.fromStatus}::"WeeklyLogStatus"
         AND status IN ('DRAFT', 'NEEDS_REVISION')
   RETURNING id`;
    return rows.length === 1;
  }
}
