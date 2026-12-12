import type { AttachmentOutcome, AttachmentStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export interface AttachmentForFinalEvaluation {
  id: string;
  status: AttachmentStatus;
  universitySupervisorId: string | null;
  studentUserId: string;
}

const evaluationInclude = {
  ratings: { include: { criterion: true }, orderBy: { criterionId: "asc" } },
  industryEvaluationVersionUsed: { select: { versionNumber: true } },
} as const;

export type FinalEvaluationRecord = Prisma.FinalEvaluationGetPayload<{ include: typeof evaluationInclude }>;

export interface FinalRatingInput {
  criterionId: string;
  rating: number;
  comment: string | null;
}

export interface FinalEvaluationRepository {
  lockAttachment(tx: Tx, id: string): Promise<AttachmentForFinalEvaluation | null>;
  lockAttachmentForShare(tx: Tx, id: string): Promise<AttachmentForFinalEvaluation | null>;
  findAttachment(tx: Tx, id: string): Promise<AttachmentForFinalEvaluation | null>;
  createDraftIfMissing(tx: Tx, input: { attachmentId: string; userId: string }): Promise<boolean>;
  lockCurrent(tx: Tx, attachmentId: string): Promise<FinalEvaluationRecord | null>;
  findCurrent(tx: Tx, attachmentId: string): Promise<FinalEvaluationRecord | null>;
  updateDraft(tx: Tx, input: { id: string; userId: string; outcome: AttachmentOutcome | null }): Promise<boolean>;
  replaceRatings(tx: Tx, evaluationId: string, ratings: readonly FinalRatingInput[]): Promise<void>;
  freezeIndustryEvaluation(tx: Tx, attachmentId: string): Promise<string | null>;
  markFinalized(
    tx: Tx,
    input: {
      id: string;
      userId: string;
      outcome: AttachmentOutcome;
      overallScore: string;
      industryVersionId: string | null;
    },
  ): Promise<boolean>;
  completeAttachment(
    tx: Tx,
    input: { id: string; fromStatus: AttachmentStatus; outcome: AttachmentOutcome },
  ): Promise<boolean>;
}

const attachmentSelect = {
  id: true,
  status: true,
  universitySupervisorId: true,
  student: { select: { userId: true } },
} as const;

export class PrismaFinalEvaluationRepository implements FinalEvaluationRepository {
  async findAttachment(tx: Tx, id: string): Promise<AttachmentForFinalEvaluation | null> {
    const row = await tx.attachment.findUnique({ where: { id }, select: attachmentSelect });
    return row
      ? {
          id: row.id,
          status: row.status,
          universitySupervisorId: row.universitySupervisorId,
          studentUserId: row.student.userId,
        }
      : null;
  }

  async lockAttachment(tx: Tx, id: string): Promise<AttachmentForFinalEvaluation | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR UPDATE`;
    return locked.length === 0 ? null : this.findAttachment(tx, id);
  }

  async lockAttachmentForShare(tx: Tx, id: string): Promise<AttachmentForFinalEvaluation | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR SHARE`;
    return locked.length === 0 ? null : this.findAttachment(tx, id);
  }

  async createDraftIfMissing(tx: Tx, input: { attachmentId: string; userId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO final_evaluations ("id", "attachmentId", "universitySupervisorId", "status", "createdAt", "updatedAt")
      VALUES (gen_random_uuid()::text, ${input.attachmentId}, ${input.userId}, 'DRAFT',
              (clock_timestamp() AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC'))
      ON CONFLICT ("attachmentId") WHERE "supersededAt" IS NULL DO NOTHING
      RETURNING "id"`;
    return rows.length === 1;
  }

  async findCurrent(tx: Tx, attachmentId: string): Promise<FinalEvaluationRecord | null> {
    return tx.finalEvaluation.findFirst({
      where: { attachmentId, supersededAt: null },
      include: evaluationInclude,
    });
  }

  async lockCurrent(tx: Tx, attachmentId: string): Promise<FinalEvaluationRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM final_evaluations
       WHERE "attachmentId" = ${attachmentId} AND "supersededAt" IS NULL FOR UPDATE`;
    return locked.length === 0 ? null : this.findCurrent(tx, attachmentId);
  }

  async updateDraft(
    tx: Tx,
    input: { id: string; userId: string; outcome: AttachmentOutcome | null },
  ): Promise<boolean> {
    const result = await tx.finalEvaluation.updateMany({
      where: { id: input.id, status: "DRAFT", supersededAt: null },
      data: { universitySupervisorId: input.userId, outcome: input.outcome },
    });
    return result.count === 1;
  }

  async replaceRatings(tx: Tx, evaluationId: string, ratings: readonly FinalRatingInput[]): Promise<void> {
    await tx.finalEvaluationRating.deleteMany({ where: { finalEvaluationId: evaluationId } });
    await tx.finalEvaluationRating.createMany({
      data: ratings.map((rating) => ({ finalEvaluationId: evaluationId, ...rating })),
    });
  }

  async freezeIndustryEvaluation(tx: Tx, attachmentId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM industry_evaluations WHERE "attachmentId" = ${attachmentId} FOR UPDATE`;
    const evaluationId = rows[0]?.id;
    if (!evaluationId) return null;
    await tx.$executeRaw`
      UPDATE industry_evaluations
         SET "isLocked" = true,
             "lockedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${evaluationId} AND "isLocked" = false`;
    const version = await tx.industryEvaluationVersion.findFirst({
      where: { industryEvaluationId: evaluationId },
      orderBy: { versionNumber: "desc" },
      select: { id: true },
    });
    return version?.id ?? null;
  }

  async markFinalized(
    tx: Tx,
    input: {
      id: string;
      userId: string;
      outcome: AttachmentOutcome;
      overallScore: string;
      industryVersionId: string | null;
    },
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE final_evaluations
         SET "status" = 'FINALIZED',
             "universitySupervisorId" = ${input.userId},
             "overallScore" = ${input.overallScore}::numeric,
             "outcome" = ${input.outcome}::"AttachmentOutcome",
             "industryEvaluationVersionIdUsed" = ${input.industryVersionId},
             "finalizedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id} AND "status" = 'DRAFT' AND "supersededAt" IS NULL
   RETURNING "id"`;
    return rows.length === 1;
  }

  async completeAttachment(
    tx: Tx,
    input: { id: string; fromStatus: AttachmentStatus; outcome: AttachmentOutcome },
  ): Promise<boolean> {
    const result = await tx.attachment.updateMany({
      where: { id: input.id, status: input.fromStatus },
      data:
        input.fromStatus === "COMPLETION_PENDING"
          ? { status: "COMPLETED", outcome: input.outcome }
          : { outcome: input.outcome },
    });
    return result.count === 1;
  }
}
