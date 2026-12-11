import type { ApplicationStatus, OrganizationStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import type { ProfileFields } from "../student-profile/student-profile.completeness";

/** O-5: a student with an attachment in any of these states cannot start a new application. */
export const NON_TERMINAL_ATTACHMENT_STATUSES = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"] as const;

/** O-4: what a student may cancel (pre-claim). Must match the status list in the cancel SQL below. */
export const STUDENT_CANCELLABLE_STATUSES = ["DRAFT", "ADMIN_CREATED", "UNDER_REVIEW", "APPROVED"] as const;

/** D7: the unresolved statuses (the same set as the partial unique index). */
const UNRESOLVED_STATUSES: ApplicationStatus[] = [
  "ADMIN_CREATED",
  "DRAFT",
  "SUBMITTED",
  "UNDER_REVIEW",
  "APPROVED",
  "CLAIMED",
];

const applicationInclude = {
  organization: { select: { id: true, name: true } },
  attachment: { select: { id: true } },
} as const;

export type ApplicationRecord = Prisma.AttachmentApplicationGetPayload<{ include: typeof applicationInclude }>;

export interface ApplicationListQuery {
  status?: ApplicationStatus;
  limit: number;
  cursor?: string;
}

/**
 * Every transition is a single conditional UPDATE guarded by the expected status, with timestamps from the
 * database clock. Callers lock the application row first (lockById) and the organization row second.
 */
export interface ApplicationRepository {
  lockById(tx: Tx, id: string): Promise<ApplicationRecord | null>;
  findOwned(tx: Tx, studentId: string, id: string): Promise<ApplicationRecord | null>;
  listOwned(tx: Tx, studentId: string, query: ApplicationListQuery): Promise<ApplicationRecord[]>;
  findUnresolvedIdForStudent(tx: Tx, studentId: string): Promise<string | null>;
  hasNonTerminalAttachment(tx: Tx, studentId: string): Promise<boolean>;
  /** FOR SHARE: lifecycle transitions of the organization wait until this transaction ends. */
  lockOrganizationForShare(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null>;
  getProfileFields(tx: Tx, studentId: string): Promise<ProfileFields | null>;
  insertDraft(
    tx: Tx,
    input: { studentId: string; organizationId: string; createdById: string },
  ): Promise<ApplicationRecord>;
  updateDraftOrganization(tx: Tx, id: string, organizationId: string): Promise<boolean>;
  /** DRAFT -> UNDER_REVIEW (passes through SUBMITTED within the same statement). */
  submitDraft(tx: Tx, id: string): Promise<boolean>;
  /** ADMIN_CREATED -> UNDER_REVIEW, setting studentAcknowledgedAt. */
  acknowledge(tx: Tx, id: string): Promise<boolean>;
  cancel(tx: Tx, input: { id: string; cancelledById: string; reason: string | null }): Promise<boolean>;
}

export class PrismaApplicationRepository implements ApplicationRepository {
  async lockById(tx: Tx, id: string): Promise<ApplicationRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachment_applications WHERE "id" = ${id} FOR UPDATE`;
    return locked.length === 0 ? null : tx.attachmentApplication.findUnique({ where: { id }, include: applicationInclude });
  }

  async findOwned(tx: Tx, studentId: string, id: string): Promise<ApplicationRecord | null> {
    return tx.attachmentApplication.findFirst({ where: { id, studentId }, include: applicationInclude });
  }

  async listOwned(tx: Tx, studentId: string, query: ApplicationListQuery): Promise<ApplicationRecord[]> {
    return tx.attachmentApplication.findMany({
      where: { studentId, ...(query.status ? { status: query.status } : {}) },
      include: applicationInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
  }

  async findUnresolvedIdForStudent(tx: Tx, studentId: string): Promise<string | null> {
    const row = await tx.attachmentApplication.findFirst({
      where: { studentId, status: { in: UNRESOLVED_STATUSES } },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async hasNonTerminalAttachment(tx: Tx, studentId: string): Promise<boolean> {
    const count = await tx.attachment.count({
      where: { studentId, status: { in: [...NON_TERMINAL_ATTACHMENT_STATUSES] } },
    });
    return count > 0;
  }

  async lockOrganizationForShare(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null> {
    const rows = await tx.$queryRaw<{ status: OrganizationStatus }[]>`
      SELECT status::text AS status FROM organizations WHERE id = ${organizationId} FOR SHARE`;
    return rows[0] ?? null;
  }

  async getProfileFields(tx: Tx, studentId: string): Promise<ProfileFields | null> {
    return tx.studentProfile.findUnique({
      where: { id: studentId },
      select: {
        university: true,
        faculty: true,
        department: true,
        course: true,
        yearOfStudy: true,
        phone: true,
        expectedGraduation: true,
      },
    });
  }

  async insertDraft(
    tx: Tx,
    input: { studentId: string; organizationId: string; createdById: string },
  ): Promise<ApplicationRecord> {
    return tx.attachmentApplication.create({
      data: { ...input, status: "DRAFT" },
      include: applicationInclude,
    });
  }

  async updateDraftOrganization(tx: Tx, id: string, organizationId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "organizationId" = ${organizationId},
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${id} AND "status" = 'DRAFT'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async submitDraft(tx: Tx, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'UNDER_REVIEW',
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${id} AND "status" = 'DRAFT'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async acknowledge(tx: Tx, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'UNDER_REVIEW',
             "studentAcknowledgedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${id} AND "status" = 'ADMIN_CREATED'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async cancel(tx: Tx, input: { id: string; cancelledById: string; reason: string | null }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'CANCELLED',
             "cancelledAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "cancelledById" = ${input.cancelledById},
             "cancellationReason" = ${input.reason}::text,
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id}
         AND "status" IN ('DRAFT', 'ADMIN_CREATED', 'UNDER_REVIEW', 'APPROVED')
   RETURNING "id"`;
    return rows.length === 1;
  }
}
