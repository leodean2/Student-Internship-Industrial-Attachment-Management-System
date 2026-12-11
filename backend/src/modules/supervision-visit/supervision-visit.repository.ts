import type { AttachmentStatus, Prisma, SupervisionVisit } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import type { CreateVisitInput } from "./supervision-visit.validation";

export interface AttachmentForVisit {
  id: string;
  status: AttachmentStatus;
  studentId: string;
  universitySupervisorId: string | null;
}

const attachmentSelect = {
  id: true,
  status: true,
  studentId: true,
  universitySupervisorId: true,
} as const;

const acknowledgementInclude = {
  attachment: { select: { studentId: true } },
} as const;

export type VisitForAcknowledgement = Prisma.SupervisionVisitGetPayload<{
  include: typeof acknowledgementInclude;
}>;

export interface SupervisionVisitRepository {
  findAttachment(tx: Tx, attachmentId: string): Promise<AttachmentForVisit | null>;
  lockAttachmentForShare(tx: Tx, attachmentId: string): Promise<AttachmentForVisit | null>;
  createVisit(
    tx: Tx,
    input: CreateVisitInput & { attachmentId: string; universitySupervisorId: string },
  ): Promise<SupervisionVisit>;
  listVisits(tx: Tx, attachmentId: string): Promise<SupervisionVisit[]>;
  lockVisit(tx: Tx, visitId: string): Promise<VisitForAcknowledgement | null>;
  acknowledge(tx: Tx, input: { visitId: string; comment: string | null }): Promise<boolean>;
}

export class PrismaSupervisionVisitRepository implements SupervisionVisitRepository {
  async findAttachment(tx: Tx, attachmentId: string): Promise<AttachmentForVisit | null> {
    return tx.attachment.findUnique({ where: { id: attachmentId }, select: attachmentSelect });
  }

  async lockAttachmentForShare(tx: Tx, attachmentId: string): Promise<AttachmentForVisit | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${attachmentId} FOR SHARE`;
    return rows.length === 0 ? null : this.findAttachment(tx, attachmentId);
  }

  async createVisit(
    tx: Tx,
    input: CreateVisitInput & { attachmentId: string; universitySupervisorId: string },
  ): Promise<SupervisionVisit> {
    return tx.supervisionVisit.create({ data: input });
  }

  async listVisits(tx: Tx, attachmentId: string): Promise<SupervisionVisit[]> {
    return tx.supervisionVisit.findMany({
      where: { attachmentId },
      orderBy: [{ visitDate: "asc" }, { id: "asc" }],
    });
  }

  async lockVisit(tx: Tx, visitId: string): Promise<VisitForAcknowledgement | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM supervision_visits WHERE "id" = ${visitId} FOR UPDATE`;
    return rows.length === 0
      ? null
      : tx.supervisionVisit.findUnique({ where: { id: visitId }, include: acknowledgementInclude });
  }

  async acknowledge(tx: Tx, input: { visitId: string; comment: string | null }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE supervision_visits
         SET "studentAcknowledgedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "studentComment" = ${input.comment}
       WHERE "id" = ${input.visitId} AND "studentAcknowledgedAt" IS NULL
   RETURNING "id"`;
    return rows.length === 1;
  }
}
