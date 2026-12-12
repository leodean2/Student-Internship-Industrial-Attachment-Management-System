import type {
  AttachmentStatus,
  EvaluationCriterion,
  Prisma,
} from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export interface AttachmentForIndustryEvaluation {
  id: string;
  status: AttachmentStatus;
  organizationId: string;
  organizationSupervisorId: string;
  universitySupervisorId: string | null;
  studentUserId: string;
  hasFinalizedEvaluation: boolean;
}

export interface IndustryRatingInput {
  criterionId: string;
  rating: number;
  comment: string | null;
}

export interface IndustryEvaluationSnapshotEntry {
  code: string;
  name: string;
  weight: string;
  rating: number;
  comment: string | null;
}

const evaluationInclude = {
  ratings: {
    include: { criterion: true },
    orderBy: { criterionId: "asc" },
  },
  versions: { orderBy: { versionNumber: "asc" } },
} as const;

export type IndustryEvaluationRecord = Prisma.IndustryEvaluationGetPayload<{
  include: typeof evaluationInclude;
}>;

export interface IndustryEvaluationRepository {
  findAttachment(tx: Tx, id: string): Promise<AttachmentForIndustryEvaluation | null>;
  lockAttachment(tx: Tx, id: string): Promise<AttachmentForIndustryEvaluation | null>;
  findEvaluation(tx: Tx, attachmentId: string): Promise<IndustryEvaluationRecord | null>;
  lockEvaluation(tx: Tx, attachmentId: string): Promise<IndustryEvaluationRecord | null>;
  createEvaluationIfMissing(
    tx: Tx,
    input: { attachmentId: string; submittedByUserId: string },
  ): Promise<void>;
  updateSubmitter(tx: Tx, input: { id: string; submittedByUserId: string }): Promise<boolean>;
  replaceRatings(tx: Tx, evaluationId: string, ratings: readonly IndustryRatingInput[]): Promise<void>;
  insertVersion(
    tx: Tx,
    input: {
      evaluationId: string;
      versionNumber: number;
      snapshot: readonly IndustryEvaluationSnapshotEntry[];
    },
  ): Promise<void>;
}

const attachmentSelect = {
  id: true,
  status: true,
  organizationId: true,
  organizationSupervisorId: true,
  universitySupervisorId: true,
  student: { select: { userId: true } },
  finalEvaluations: {
    where: { supersededAt: null },
    select: { status: true },
  },
} as const;

export class PrismaIndustryEvaluationRepository implements IndustryEvaluationRepository {
  async findAttachment(tx: Tx, id: string): Promise<AttachmentForIndustryEvaluation | null> {
    const row = await tx.attachment.findUnique({ where: { id }, select: attachmentSelect });
    return row ? this.toAttachment(row) : null;
  }

  async lockAttachment(tx: Tx, id: string): Promise<AttachmentForIndustryEvaluation | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR SHARE`;
    return locked.length === 0 ? null : this.findAttachment(tx, id);
  }

  async findEvaluation(tx: Tx, attachmentId: string): Promise<IndustryEvaluationRecord | null> {
    return tx.industryEvaluation.findUnique({
      where: { attachmentId },
      include: evaluationInclude,
    });
  }

  async lockEvaluation(tx: Tx, attachmentId: string): Promise<IndustryEvaluationRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM industry_evaluations WHERE "attachmentId" = ${attachmentId} FOR UPDATE`;
    return locked.length === 0 ? null : this.findEvaluation(tx, attachmentId);
  }

  async createEvaluationIfMissing(
    tx: Tx,
    input: { attachmentId: string; submittedByUserId: string },
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO industry_evaluations ("id", "attachmentId", "submittedByUserId", "isLocked", "createdAt", "updatedAt")
      VALUES (gen_random_uuid()::text, ${input.attachmentId}, ${input.submittedByUserId}, false,
              (clock_timestamp() AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC'))
      ON CONFLICT ("attachmentId") DO NOTHING`;
  }

  async updateSubmitter(tx: Tx, input: { id: string; submittedByUserId: string }): Promise<boolean> {
    const result = await tx.industryEvaluation.updateMany({
      where: { id: input.id, isLocked: false },
      data: { submittedByUserId: input.submittedByUserId },
    });
    return result.count === 1;
  }

  async replaceRatings(tx: Tx, evaluationId: string, ratings: readonly IndustryRatingInput[]): Promise<void> {
    await tx.industryEvaluationRating.deleteMany({ where: { industryEvaluationId: evaluationId } });
    await tx.industryEvaluationRating.createMany({
      data: ratings.map((rating) => ({ industryEvaluationId: evaluationId, ...rating })),
    });
  }

  async insertVersion(
    tx: Tx,
    input: {
      evaluationId: string;
      versionNumber: number;
      snapshot: readonly IndustryEvaluationSnapshotEntry[];
    },
  ): Promise<void> {
    await tx.industryEvaluationVersion.create({
      data: {
        industryEvaluationId: input.evaluationId,
        versionNumber: input.versionNumber,
        snapshot: input.snapshot.map(
          (entry): Prisma.InputJsonObject => ({
            code: entry.code,
            name: entry.name,
            weight: entry.weight,
            rating: entry.rating,
            comment: entry.comment,
          }),
        ),
      },
    });
  }

  private toAttachment(
    row: Prisma.AttachmentGetPayload<{ select: typeof attachmentSelect }>,
  ): AttachmentForIndustryEvaluation {
    return {
      id: row.id,
      status: row.status,
      organizationId: row.organizationId,
      organizationSupervisorId: row.organizationSupervisorId,
      universitySupervisorId: row.universitySupervisorId,
      studentUserId: row.student.userId,
      hasFinalizedEvaluation: row.finalEvaluations.some((evaluation) => evaluation.status === "FINALIZED"),
    };
  }
}
