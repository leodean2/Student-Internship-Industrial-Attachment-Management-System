import type { ReportingScheduleConfig } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export const REPORTING_SCHEDULE_ID = 1;

export interface ReportingScheduleRepository {
  find(tx: Tx): Promise<ReportingScheduleConfig | null>;
  lock(tx: Tx): Promise<ReportingScheduleConfig | null>;
  updateOffset(
    tx: Tx,
    input: { offsetDays: number; updatedByUserId: string },
  ): Promise<ReportingScheduleConfig>;
}

export class PrismaReportingScheduleRepository implements ReportingScheduleRepository {
  async find(tx: Tx): Promise<ReportingScheduleConfig | null> {
    return tx.reportingScheduleConfig.findUnique({ where: { id: REPORTING_SCHEDULE_ID } });
  }

  async lock(tx: Tx): Promise<ReportingScheduleConfig | null> {
    const rows = await tx.$queryRaw<{ id: number }[]>`
      SELECT "id" FROM reporting_schedule_config WHERE "id" = ${REPORTING_SCHEDULE_ID} FOR UPDATE`;
    return rows.length === 0 ? null : this.find(tx);
  }

  async updateOffset(
    tx: Tx,
    input: { offsetDays: number; updatedByUserId: string },
  ): Promise<ReportingScheduleConfig> {
    return tx.reportingScheduleConfig.update({
      where: { id: REPORTING_SCHEDULE_ID },
      data: { submissionDeadlineOffsetDays: input.offsetDays, updatedByUserId: input.updatedByUserId },
    });
  }
}
