import { Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import { DOCUMENT_ORPHAN_SWEEP_JOB_NAME } from "./orphan-sweep.job-name";

export interface OrphanSweepCutoffs {
  orphanCutoff: Date;
  missingVersionCutoff: Date;
}

export interface OrphanSweepRepository {
  startJobRun(tx: Tx): Promise<string>;
  cutoffs(tx: Tx, minOrphanAgeMs: number, minMissingAgeMs: number): Promise<OrphanSweepCutoffs>;
  findOldVersionStorageKeys(tx: Tx, cutoff: Date, prefix: string): Promise<string[]>;
  isStorageKeyReferenced(tx: Tx, key: string): Promise<boolean>;
  finishJobRun(
    tx: Tx,
    jobRunId: string,
    result: { itemsProcessed: number; itemsFailed: number; status: "SUCCESS" | "PARTIAL_FAILURE" | "FAILED" },
  ): Promise<void>;
}

export class PrismaOrphanSweepRepository implements OrphanSweepRepository {
  async startJobRun(tx: Tx): Promise<string> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO job_runs (id, "jobName", "startedAt", "itemsProcessed", "itemsFailed", status)
      VALUES (gen_random_uuid()::text, ${DOCUMENT_ORPHAN_SWEEP_JOB_NAME},
              (clock_timestamp() AT TIME ZONE 'UTC'), 0, 0, 'RUNNING')
      RETURNING id`;
    const row = rows[0];
    if (!row) throw new Error("Failed to create a document orphan sweep job run.");
    return row.id;
  }

  async cutoffs(
    tx: Tx,
    minOrphanAgeMs: number,
    minMissingAgeMs: number,
  ): Promise<OrphanSweepCutoffs> {
    const rows = await tx.$queryRaw<OrphanSweepCutoffs[]>`
      SELECT
        (clock_timestamp() AT TIME ZONE 'UTC') - (${minOrphanAgeMs}::double precision * INTERVAL '1 millisecond') AS "orphanCutoff",
        (clock_timestamp() AT TIME ZONE 'UTC') - (${minMissingAgeMs}::double precision * INTERVAL '1 millisecond') AS "missingVersionCutoff"`;
    const cutoff = rows[0];
    if (!cutoff) throw new Error("Failed to read document orphan sweep cutoffs.");
    return cutoff;
  }

  async findOldVersionStorageKeys(tx: Tx, cutoff: Date, prefix: string): Promise<string[]> {
    const rows = await tx.$queryRaw<{ storageKey: string }[]>(Prisma.sql`
      SELECT "storageKey"
        FROM document_versions
       WHERE "uploadedAt" < ${cutoff}
         AND "storageKey" LIKE ${`${prefix}%`}
       ORDER BY "uploadedAt", id`);
    return rows.map((row) => row.storageKey);
  }

  async isStorageKeyReferenced(tx: Tx, key: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM document_versions WHERE "storageKey" = ${key}
      ) AS exists`;
    if (!rows[0]) throw new Error("Failed to check document storage-key references.");
    return rows[0].exists;
  }

  async finishJobRun(
    tx: Tx,
    jobRunId: string,
    result: { itemsProcessed: number; itemsFailed: number; status: "SUCCESS" | "PARTIAL_FAILURE" | "FAILED" },
  ): Promise<void> {
    if (
      !Number.isInteger(result.itemsProcessed) ||
      result.itemsProcessed < 0 ||
      !Number.isInteger(result.itemsFailed) ||
      result.itemsFailed < 0 ||
      result.itemsFailed > result.itemsProcessed
    ) {
      throw new RangeError("Invalid document orphan sweep job-run counts.");
    }
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE job_runs
         SET "finishedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "itemsProcessed" = ${result.itemsProcessed},
             "itemsFailed" = ${result.itemsFailed},
             status = ${result.status}::"JobRunStatus"
       WHERE id = ${jobRunId}
         AND "jobName" = ${DOCUMENT_ORPHAN_SWEEP_JOB_NAME}
         AND status = 'RUNNING'`);
    if (updated !== 1) throw new Error("Document orphan sweep job-run finalization did not update exactly one row.");
  }
}
