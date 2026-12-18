import { Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import { ATTACHMENT_LIFECYCLE_JOB_NAME } from "./lifecycle.job-name";

export const LIFECYCLE_BATCH_SIZE = 200;

export type LifecycleRunStatus = "SUCCESS" | "PARTIAL_FAILURE" | "FAILED";

export interface BlockedSummary {
  count: number;
  sampleIds: string[];
}

export interface LifecycleCandidates {
  activatable: string[];
  completionDue: string[];
  blockedNoSupervisor: BlockedSummary;
  blockedStudentInactive: BlockedSummary;
  truncated: boolean;
}

export interface AttachmentLifecycleRepository {
  startJobRun(tx: Tx): Promise<string>;
  finishJobRun(
    tx: Tx,
    jobRunId: string,
    result: { itemsProcessed: number; itemsFailed: number; status: LifecycleRunStatus },
  ): Promise<void>;
  findCandidates(tx: Tx, limit: number): Promise<LifecycleCandidates>;
  lockAttachment(tx: Tx, id: string): Promise<boolean>;
  activate(tx: Tx, id: string): Promise<boolean>;
  markCompletionPending(tx: Tx, id: string): Promise<boolean>;
}

export class PrismaAttachmentLifecycleRepository implements AttachmentLifecycleRepository {
  async startJobRun(tx: Tx): Promise<string> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO job_runs (id, "jobName", "startedAt", "itemsProcessed", "itemsFailed", status)
      VALUES (gen_random_uuid()::text, ${ATTACHMENT_LIFECYCLE_JOB_NAME}, (clock_timestamp() AT TIME ZONE 'UTC'), 0, 0, 'RUNNING')
      RETURNING id`;
    const row = rows[0];
    if (!row) throw new Error("Failed to create an attachment lifecycle job run.");
    return row.id;
  }

  async finishJobRun(
    tx: Tx,
    jobRunId: string,
    result: { itemsProcessed: number; itemsFailed: number; status: LifecycleRunStatus },
  ): Promise<void> {
    if (
      !Number.isInteger(result.itemsProcessed) ||
      result.itemsProcessed < 0 ||
      !Number.isInteger(result.itemsFailed) ||
      result.itemsFailed < 0 ||
      result.itemsFailed > result.itemsProcessed
    ) {
      throw new RangeError("Invalid attachment lifecycle job-run counts.");
    }
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE job_runs
         SET "finishedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "itemsProcessed" = ${result.itemsProcessed},
             "itemsFailed" = ${result.itemsFailed},
             status = ${result.status}::"JobRunStatus"
       WHERE id = ${jobRunId}
         AND "jobName" = ${ATTACHMENT_LIFECYCLE_JOB_NAME}
         AND status = 'RUNNING'`);
    if (updated !== 1) throw new Error("Attachment lifecycle job-run finalization did not update exactly one row.");
  }

  async findCandidates(tx: Tx, limit: number): Promise<LifecycleCandidates> {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit must be a positive integer");

    const activatable = await tx.$queryRaw<{ id: string }[]>`
      SELECT a.id
        FROM attachments a
        JOIN student_profiles sp ON sp.id = a."studentId"
        JOIN users u ON u.id = sp."userId"
       WHERE a.status = 'CONFIRMED'
         AND a."startDate"::date <= (clock_timestamp() AT TIME ZONE 'UTC')::date
         AND a."universitySupervisorId" IS NOT NULL
         AND u.status = 'ACTIVE'
       ORDER BY a."startDate", a.id
       LIMIT ${limit + 1}`;

    const completionDue = await tx.$queryRaw<{ id: string }[]>`
      SELECT a.id
        FROM attachments a
       WHERE a.status = 'ACTIVE'
         AND a."endDate"::date < (clock_timestamp() AT TIME ZONE 'UTC')::date
       ORDER BY a."endDate", a.id
       LIMIT ${limit + 1}`;

    const noSupervisor = await tx.$queryRaw<{ id: string; total: number }[]>`
      SELECT a.id, (count(*) OVER ())::int AS total
        FROM attachments a
       WHERE a.status = 'CONFIRMED'
         AND a."startDate"::date <= (clock_timestamp() AT TIME ZONE 'UTC')::date
         AND a."universitySupervisorId" IS NULL
       ORDER BY a."startDate", a.id
       LIMIT ${limit}`;

    const studentInactive = await tx.$queryRaw<{ id: string; total: number }[]>`
      SELECT a.id, (count(*) OVER ())::int AS total
        FROM attachments a
        JOIN student_profiles sp ON sp.id = a."studentId"
        JOIN users u ON u.id = sp."userId"
       WHERE a.status = 'CONFIRMED'
         AND a."startDate"::date <= (clock_timestamp() AT TIME ZONE 'UTC')::date
         AND a."universitySupervisorId" IS NOT NULL
         AND u.status <> 'ACTIVE'
       ORDER BY a."startDate", a.id
       LIMIT ${limit}`;

    return {
      activatable: activatable.slice(0, limit).map((row) => row.id),
      completionDue: completionDue.slice(0, limit).map((row) => row.id),
      blockedNoSupervisor: { count: noSupervisor[0]?.total ?? 0, sampleIds: noSupervisor.map((row) => row.id) },
      blockedStudentInactive: {
        count: studentInactive[0]?.total ?? 0,
        sampleIds: studentInactive.map((row) => row.id),
      },
      truncated:
        activatable.length > limit ||
        completionDue.length > limit ||
        (noSupervisor[0]?.total ?? 0) > limit ||
        (studentInactive[0]?.total ?? 0) > limit,
    };
  }

  async lockAttachment(tx: Tx, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM attachments WHERE id = ${id} FOR UPDATE`;
    return rows.length === 1;
  }

  async activate(tx: Tx, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachments a
         SET status = 'ACTIVE',
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE a.id = ${id}
         AND a.status = 'CONFIRMED'
         AND a."startDate"::date <= (clock_timestamp() AT TIME ZONE 'UTC')::date
         AND a."universitySupervisorId" IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM student_profiles sp
             JOIN users u ON u.id = sp."userId"
            WHERE sp.id = a."studentId" AND u.status = 'ACTIVE')
   RETURNING a.id`;
    return rows.length === 1;
  }

  async markCompletionPending(tx: Tx, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachments a
         SET status = 'COMPLETION_PENDING',
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE a.id = ${id}
         AND a.status = 'ACTIVE'
         AND a."endDate"::date < (clock_timestamp() AT TIME ZONE 'UTC')::date
   RETURNING a.id`;
    return rows.length === 1;
  }
}
