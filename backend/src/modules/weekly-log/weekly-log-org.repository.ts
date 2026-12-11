import type { Tx } from "../../infrastructure/transaction";
import {
  PrismaWeeklyLogRepository,
  type AttachmentForLogs,
  type WeeklyLogRepository,
} from "./weekly-log.repository";

export interface AttachmentForOrg extends AttachmentForLogs {
  organizationSupervisorId: string;
  student: { user: { name: string } };
}

export interface WeeklyLogOrgRepository
  extends Pick<WeeklyLogRepository, "getDeadlineOffsetDays" | "lockLog" | "findLog" | "listLogs"> {
  findAttachmentForOrg(tx: Tx, id: string): Promise<AttachmentForOrg | null>;
  lockAttachmentForOrgShare(tx: Tx, id: string): Promise<AttachmentForOrg | null>;
  markVerified(tx: Tx, input: { id: string; verifierUserId: string }): Promise<boolean>;
}

export class PrismaWeeklyLogOrgRepository extends PrismaWeeklyLogRepository implements WeeklyLogOrgRepository {
  async findAttachmentForOrg(tx: Tx, id: string): Promise<AttachmentForOrg | null> {
    return tx.attachment.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        studentId: true,
        startDate: true,
        endDate: true,
        reportingPeriodLengthDays: true,
        organizationSupervisorId: true,
        student: { select: { user: { select: { name: true } } } },
      },
    });
  }

  async lockAttachmentForOrgShare(tx: Tx, id: string): Promise<AttachmentForOrg | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR SHARE`;
    return locked.length === 0 ? null : this.findAttachmentForOrg(tx, id);
  }

  async markVerified(tx: Tx, input: { id: string; verifierUserId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE weekly_logs
         SET "orgVerifiedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "orgVerifiedBy" = ${input.verifierUserId}
       WHERE id = ${input.id}
         AND "orgVerifiedAt" IS NULL
         AND status IN ('SUBMITTED', 'REVIEWED')
   RETURNING id`;
    return rows.length === 1;
  }
}
