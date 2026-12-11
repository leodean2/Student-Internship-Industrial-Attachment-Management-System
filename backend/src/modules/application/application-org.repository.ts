import type { ApplicationStatus, OrganizationStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import { NON_TERMINAL_ATTACHMENT_STATUSES } from "./application.repository";

const orgInclude = {
  organization: { select: { id: true, name: true } },
  attachment: { select: { id: true } },
  student: {
    select: {
      id: true,
      university: true,
      course: true,
      yearOfStudy: true,
      user: { select: { name: true } },
    },
  },
} as const;

export type OrgApplicationRecord = Prisma.AttachmentApplicationGetPayload<{ include: typeof orgInclude }>;

export interface SupervisorScope {
  organizationIds: string[];
  profileIds: string[];
}

export interface OrgApplicationListQuery {
  status?: ApplicationStatus;
  limit: number;
  cursor?: string;
}

export interface ApplicationOrgRepository {
  lockById(tx: Tx, id: string): Promise<OrgApplicationRecord | null>;
  findById(tx: Tx, id: string): Promise<OrgApplicationRecord | null>;
  listVisible(tx: Tx, scope: SupervisorScope, query: OrgApplicationListQuery): Promise<OrgApplicationRecord[]>;
  findVisible(tx: Tx, scope: SupervisorScope, id: string): Promise<OrgApplicationRecord | null>;
  lockOrganizationForShare(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null>;
  hasNonTerminalAttachment(tx: Tx, studentId: string): Promise<boolean>;
  getReportingPeriodLengthDays(tx: Tx): Promise<number | null>;
  /**
   * #115: the student's most recent ENDED_EARLY attachment that has no successor, locked FOR UPDATE so the
   * replacement link is created atomically with the new attachment. Null when there is none.
   */
  findReplaceableAttachmentForUpdate(tx: Tx, studentId: string): Promise<string | null>;
  claim(tx: Tx, input: { id: string; profileId: string }): Promise<boolean>;
  createAttachment(
    tx: Tx,
    input: {
      applicationId: string;
      studentId: string;
      organizationId: string;
      organizationSupervisorId: string;
      /** #115: set when this attachment replaces an ENDED_EARLY one. UNIQUE in the database. */
      previousAttachmentId: string | null;
      startDate: Date;
      endDate: Date;
      reportingPeriodLengthDays: number;
    },
  ): Promise<{ id: string }>;
  markAccepted(tx: Tx, input: { id: string; profileId: string }): Promise<boolean>;
  decline(tx: Tx, input: { id: string; profileId: string; reason: string }): Promise<boolean>;
}

const visibleWhere = (scope: SupervisorScope): Prisma.AttachmentApplicationWhereInput => ({
  organizationId: { in: scope.organizationIds },
  OR: [{ status: "APPROVED" }, { claimedBySupervisorId: { in: scope.profileIds } }],
});

export class PrismaApplicationOrgRepository implements ApplicationOrgRepository {
  async lockById(tx: Tx, id: string): Promise<OrgApplicationRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachment_applications WHERE "id" = ${id} FOR UPDATE`;
    return locked.length === 0 ? null : this.findById(tx, id);
  }

  async findById(tx: Tx, id: string): Promise<OrgApplicationRecord | null> {
    return tx.attachmentApplication.findUnique({ where: { id }, include: orgInclude });
  }

  async listVisible(
    tx: Tx,
    scope: SupervisorScope,
    query: OrgApplicationListQuery,
  ): Promise<OrgApplicationRecord[]> {
    return tx.attachmentApplication.findMany({
      where: { AND: [visibleWhere(scope), query.status ? { status: query.status } : {}] },
      include: orgInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
  }

  async findVisible(tx: Tx, scope: SupervisorScope, id: string): Promise<OrgApplicationRecord | null> {
    return tx.attachmentApplication.findFirst({
      where: { AND: [{ id }, visibleWhere(scope)] },
      include: orgInclude,
    });
  }

  async lockOrganizationForShare(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null> {
    const rows = await tx.$queryRaw<{ status: OrganizationStatus }[]>`
      SELECT status::text AS status FROM organizations WHERE id = ${organizationId} FOR SHARE`;
    return rows[0] ?? null;
  }

  async hasNonTerminalAttachment(tx: Tx, studentId: string): Promise<boolean> {
    const count = await tx.attachment.count({
      where: { studentId, status: { in: [...NON_TERMINAL_ATTACHMENT_STATUSES] } },
    });
    return count > 0;
  }

  async getReportingPeriodLengthDays(tx: Tx): Promise<number | null> {
    const config = await tx.reportingScheduleConfig.findUnique({
      where: { id: 1 },
      select: { periodLengthDays: true },
    });
    return config?.periodLengthDays ?? null;
  }

  async findReplaceableAttachmentForUpdate(tx: Tx, studentId: string): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT a.id
        FROM attachments a
        LEFT JOIN termination_records tr ON tr."attachmentId" = a.id
       WHERE a."studentId" = ${studentId}
         AND a.status = 'ENDED_EARLY'
         AND NOT EXISTS (SELECT 1 FROM attachments n WHERE n."previousAttachmentId" = a.id)
       ORDER BY COALESCE(tr."terminatedAt", a."updatedAt") DESC, a.id DESC
       LIMIT 1
         FOR UPDATE OF a`;
    return rows[0]?.id ?? null;
  }

  async claim(tx: Tx, input: { id: string; profileId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'CLAIMED',
             "claimedBySupervisorId" = ${input.profileId},
             "claimedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id} AND "status" = 'APPROVED'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async createAttachment(
    tx: Tx,
    input: {
      applicationId: string;
      studentId: string;
      organizationId: string;
      organizationSupervisorId: string;
      previousAttachmentId: string | null;
      startDate: Date;
      endDate: Date;
      reportingPeriodLengthDays: number;
    },
  ): Promise<{ id: string }> {
    return tx.attachment.create({
      data: { ...input, status: "CONFIRMED" },
      select: { id: true },
    });
  }

  async markAccepted(tx: Tx, input: { id: string; profileId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'ACCEPTED',
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id}
         AND "status" = 'CLAIMED'
         AND "claimedBySupervisorId" = ${input.profileId}
   RETURNING "id"`;
    return rows.length === 1;
  }

  async decline(tx: Tx, input: { id: string; profileId: string; reason: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'DECLINED',
             "declineReason" = ${input.reason},
             "declinedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id}
         AND "status" = 'CLAIMED'
         AND "claimedBySupervisorId" = ${input.profileId}
   RETURNING "id"`;
    return rows.length === 1;
  }
}
