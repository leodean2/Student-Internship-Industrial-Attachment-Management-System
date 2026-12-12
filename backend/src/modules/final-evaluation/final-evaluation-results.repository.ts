import type { AttachmentStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import { decodeQueueCursor } from "../weekly-log/weekly-log-review.cursor";

const resultInclude = {
  ratings: { include: { criterion: true }, orderBy: { criterionId: "asc" } },
  industryEvaluationVersionUsed: { select: { versionNumber: true, snapshot: true } },
  attachment: {
    select: {
      organization: { select: { name: true } },
      student: {
        select: {
          registrationNumber: true,
          course: true,
          yearOfStudy: true,
          user: { select: { name: true } },
        },
      },
    },
  },
} as const;

export type FinalResultRecord = Prisma.FinalEvaluationGetPayload<{ include: typeof resultInclude }>;

export interface FinalEvaluationResultsRepository {
  findFinalizedForStudent(tx: Tx, studentId: string, attachmentId: string): Promise<FinalResultRecord | null>;
  listFinalized(
    tx: Tx,
    query: { limit: number; cursor?: string; attachmentId?: string },
  ): Promise<FinalResultRecord[]>;
  listForAttachment(tx: Tx, attachmentId: string): Promise<FinalResultRecord[]>;
  lockAttachment(tx: Tx, id: string): Promise<{ id: string; status: AttachmentStatus } | null>;
  lockCurrent(tx: Tx, attachmentId: string): Promise<{ id: string; status: string } | null>;
  supersede(tx: Tx, id: string): Promise<boolean>;
  insertReopenedDraft(tx: Tx, attachmentId: string): Promise<string | null>;
  linkSuperseded(tx: Tx, input: { oldId: string; newId: string }): Promise<void>;
  clearAttachmentOutcome(
    tx: Tx,
    input: { id: string; fromStatus: AttachmentStatus; toStatus: AttachmentStatus },
  ): Promise<boolean>;
}

export class PrismaFinalEvaluationResultsRepository implements FinalEvaluationResultsRepository {
  async findFinalizedForStudent(tx: Tx, studentId: string, attachmentId: string) {
    return tx.finalEvaluation.findFirst({
      where: { attachmentId, status: "FINALIZED", supersededAt: null, attachment: { studentId } },
      include: resultInclude,
    });
  }

  async listFinalized(tx: Tx, query: { limit: number; cursor?: string; attachmentId?: string }) {
    const after = query.cursor ? decodeQueueCursor(query.cursor) : null;
    return tx.finalEvaluation.findMany({
      where: {
        status: "FINALIZED",
        ...(query.attachmentId ? { attachmentId: query.attachmentId } : {}),
        ...(after
          ? { OR: [{ finalizedAt: { lt: after.at } }, { finalizedAt: after.at, id: { lt: after.id } }] }
          : {}),
      },
      include: resultInclude,
      orderBy: [{ finalizedAt: "desc" }, { id: "desc" }],
      take: query.limit,
    });
  }

  async listForAttachment(tx: Tx, attachmentId: string) {
    return tx.finalEvaluation.findMany({
      where: { attachmentId, status: "FINALIZED" },
      include: resultInclude,
      orderBy: [{ finalizedAt: "desc" }, { id: "desc" }],
    });
  }

  async lockAttachment(tx: Tx, id: string) {
    const rows = await tx.$queryRaw<{ id: string; status: AttachmentStatus }[]>`
      SELECT "id", "status"::text AS "status" FROM attachments WHERE "id" = ${id} FOR UPDATE`;
    return rows[0] ?? null;
  }

  async lockCurrent(tx: Tx, attachmentId: string) {
    const rows = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT "id", "status"::text AS "status" FROM final_evaluations
       WHERE "attachmentId" = ${attachmentId} AND "supersededAt" IS NULL FOR UPDATE`;
    return rows[0] ?? null;
  }

  async supersede(tx: Tx, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE final_evaluations
         SET "supersededAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${id} AND "supersededAt" IS NULL AND "status" = 'FINALIZED'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async insertReopenedDraft(tx: Tx, attachmentId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO final_evaluations ("id", "attachmentId", "universitySupervisorId", "status", "createdAt", "updatedAt")
      SELECT gen_random_uuid()::text, a."id", p."userId", 'DRAFT'::"FinalEvaluationStatus",
             (clock_timestamp() AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC')
        FROM attachments a
        JOIN university_supervisor_profiles p ON p."id" = a."universitySupervisorId"
       WHERE a."id" = ${attachmentId}
   RETURNING "id"`;
    return rows[0]?.id ?? null;
  }

  async linkSuperseded(tx: Tx, input: { oldId: string; newId: string }): Promise<void> {
    await tx.$executeRaw`
      UPDATE final_evaluations SET "supersededByFinalEvaluationId" = ${input.newId} WHERE "id" = ${input.oldId}`;
  }

  async clearAttachmentOutcome(
    tx: Tx,
    input: { id: string; fromStatus: AttachmentStatus; toStatus: AttachmentStatus },
  ): Promise<boolean> {
    const result = await tx.attachment.updateMany({
      where: { id: input.id, status: input.fromStatus },
      data: { status: input.toStatus, outcome: null },
    });
    return result.count === 1;
  }
}
