import type { AttachmentStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import {
  PrismaWeeklyLogRepository,
  type AttachmentForLogs,
  type WeeklyLogRepository,
} from "./weekly-log.repository";
import { decodeQueueCursor } from "./weekly-log-review.cursor";

export const REVIEWABLE_ATTACHMENT_STATUSES: readonly AttachmentStatus[] = [
  "ACTIVE",
  "COMPLETION_PENDING",
  "ENDED_EARLY",
];

export interface StudentSummary {
  registrationNumber: string | null;
  course: string | null;
  yearOfStudy: number | null;
  user: { name: string };
}

export interface AttachmentForReview extends AttachmentForLogs {
  universitySupervisorId: string | null;
  organization: { name: string };
  student: StudentSummary;
}

const reviewAttachmentSelect = {
  id: true,
  status: true,
  studentId: true,
  startDate: true,
  endDate: true,
  reportingPeriodLengthDays: true,
  universitySupervisorId: true,
  organization: { select: { name: true } },
  student: {
    select: {
      registrationNumber: true,
      course: true,
      yearOfStudy: true,
      user: { select: { name: true } },
    },
  },
} as const;

const awaitingInclude = {
  versions: { orderBy: { versionNumber: "asc" } },
  attachment: {
    select: {
      id: true,
      startDate: true,
      endDate: true,
      reportingPeriodLengthDays: true,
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

export type AwaitingReviewRecord = Prisma.WeeklyLogGetPayload<{ include: typeof awaitingInclude }>;

export interface WeeklyLogReviewRepository
  extends Pick<WeeklyLogRepository, "getDeadlineOffsetDays" | "lockLog" | "findLog" | "listLogs"> {
  findAttachmentForReview(tx: Tx, id: string): Promise<AttachmentForReview | null>;
  lockAttachmentForReviewShare(tx: Tx, id: string): Promise<AttachmentForReview | null>;
  listAwaitingReview(
    tx: Tx,
    profileId: string,
    query: { limit: number; cursor?: string },
  ): Promise<AwaitingReviewRecord[]>;
  markReviewed(tx: Tx, input: { id: string; reviewerUserId: string }): Promise<boolean>;
  markNeedsRevision(tx: Tx, input: { id: string; reviewerUserId: string; comment: string }): Promise<boolean>;
}

export class PrismaWeeklyLogReviewRepository
  extends PrismaWeeklyLogRepository
  implements WeeklyLogReviewRepository
{
  async findAttachmentForReview(tx: Tx, id: string): Promise<AttachmentForReview | null> {
    return tx.attachment.findUnique({ where: { id }, select: reviewAttachmentSelect });
  }

  async lockAttachmentForReviewShare(tx: Tx, id: string): Promise<AttachmentForReview | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR SHARE`;
    return locked.length === 0 ? null : this.findAttachmentForReview(tx, id);
  }

  async listAwaitingReview(
    tx: Tx,
    profileId: string,
    query: { limit: number; cursor?: string },
  ): Promise<AwaitingReviewRecord[]> {
    const after = query.cursor ? decodeQueueCursor(query.cursor) : null;
    return tx.weeklyLog.findMany({
      where: {
        status: "SUBMITTED",
        attachment: {
          universitySupervisorId: profileId,
          status: { in: [...REVIEWABLE_ATTACHMENT_STATUSES] },
        },
        ...(after
          ? { OR: [{ updatedAt: { gt: after.at } }, { updatedAt: after.at, id: { gt: after.id } }] }
          : {}),
      },
      include: awaitingInclude,
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: query.limit,
    });
  }

  async markReviewed(tx: Tx, input: { id: string; reviewerUserId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE weekly_logs
         SET status = 'REVIEWED',
             "reviewedById" = ${input.reviewerUserId},
             "revisionComment" = NULL,
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE id = ${input.id} AND status = 'SUBMITTED'
   RETURNING id`;
    return rows.length === 1;
  }

  async markNeedsRevision(tx: Tx, input: { id: string; reviewerUserId: string; comment: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE weekly_logs
         SET status = 'NEEDS_REVISION',
             "reviewedById" = ${input.reviewerUserId},
             "revisionComment" = ${input.comment},
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE id = ${input.id} AND status = 'SUBMITTED'
   RETURNING id`;
    return rows.length === 1;
  }
}
