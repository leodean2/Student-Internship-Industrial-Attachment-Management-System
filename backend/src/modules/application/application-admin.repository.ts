import type { ApplicationStatus, OrganizationStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import { NON_TERMINAL_ATTACHMENT_STATUSES } from "./application.repository";

export const ADMIN_CANCELLABLE_STATUSES = [
  "ADMIN_CREATED",
  "DRAFT",
  "SUBMITTED",
  "UNDER_REVIEW",
  "APPROVED",
  "CLAIMED",
] as const;

const UNRESOLVED_STATUSES: ApplicationStatus[] = [...ADMIN_CANCELLABLE_STATUSES];

const adminInclude = {
  organization: { select: { id: true, name: true } },
  attachment: { select: { id: true } },
  student: {
    select: {
      id: true,
      registrationNumber: true,
      university: true,
      faculty: true,
      department: true,
      course: true,
      yearOfStudy: true,
      expectedGraduation: true,
      user: { select: { name: true, email: true } },
    },
  },
} as const;

export type AdminApplicationRecord = Prisma.AttachmentApplicationGetPayload<{ include: typeof adminInclude }>;

export interface AdminApplicationListQuery {
  status?: ApplicationStatus;
  studentId?: string;
  organizationId?: string;
  limit: number;
  cursor?: string;
}

export interface ApplicationAdminRepository {
  lockById(tx: Tx, id: string): Promise<AdminApplicationRecord | null>;
  findById(tx: Tx, id: string): Promise<AdminApplicationRecord | null>;
  list(tx: Tx, query: AdminApplicationListQuery): Promise<AdminApplicationRecord[]>;
  lockStudentForShare(tx: Tx, studentId: string): Promise<{ userStatus: string } | null>;
  lockOrganizationForShare(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null>;
  findUnresolvedIdForStudent(tx: Tx, studentId: string): Promise<string | null>;
  hasNonTerminalAttachment(tx: Tx, studentId: string): Promise<boolean>;
  insertAdminCreated(
    tx: Tx,
    input: { studentId: string; organizationId: string; createdById: string },
  ): Promise<AdminApplicationRecord>;
  approve(tx: Tx, input: { id: string; reviewerId: string }): Promise<boolean>;
  reject(tx: Tx, input: { id: string; reviewerId: string; reason: string }): Promise<boolean>;
  cancel(tx: Tx, input: { id: string; cancelledById: string; reason: string }): Promise<boolean>;
}

export class PrismaApplicationAdminRepository implements ApplicationAdminRepository {
  async lockById(tx: Tx, id: string): Promise<AdminApplicationRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachment_applications WHERE "id" = ${id} FOR UPDATE`;
    return locked.length === 0 ? null : this.findById(tx, id);
  }

  async findById(tx: Tx, id: string): Promise<AdminApplicationRecord | null> {
    return tx.attachmentApplication.findUnique({ where: { id }, include: adminInclude });
  }

  async list(tx: Tx, query: AdminApplicationListQuery): Promise<AdminApplicationRecord[]> {
    return tx.attachmentApplication.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.studentId ? { studentId: query.studentId } : {}),
        ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      },
      include: adminInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
  }

  async lockStudentForShare(tx: Tx, studentId: string): Promise<{ userStatus: string } | null> {
    const rows = await tx.$queryRaw<{ userStatus: string }[]>`
      SELECT u.status::text AS "userStatus"
        FROM student_profiles sp
        JOIN users u ON u.id = sp."userId"
       WHERE sp.id = ${studentId}
         FOR SHARE OF u`;
    return rows[0] ?? null;
  }

  async lockOrganizationForShare(tx: Tx, organizationId: string): Promise<{ status: OrganizationStatus } | null> {
    const rows = await tx.$queryRaw<{ status: OrganizationStatus }[]>`
      SELECT status::text AS status FROM organizations WHERE id = ${organizationId} FOR SHARE`;
    return rows[0] ?? null;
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

  async insertAdminCreated(
    tx: Tx,
    input: { studentId: string; organizationId: string; createdById: string },
  ): Promise<AdminApplicationRecord> {
    return tx.attachmentApplication.create({
      data: { ...input, status: "ADMIN_CREATED" },
      include: adminInclude,
    });
  }

  async approve(tx: Tx, input: { id: string; reviewerId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'APPROVED',
             "reviewedById" = ${input.reviewerId},
             "reviewedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id} AND "status" = 'UNDER_REVIEW'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async reject(tx: Tx, input: { id: string; reviewerId: string; reason: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'REJECTED',
             "reviewedById" = ${input.reviewerId},
             "reviewedAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "rejectionReason" = ${input.reason},
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id} AND "status" = 'UNDER_REVIEW'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async cancel(tx: Tx, input: { id: string; cancelledById: string; reason: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachment_applications
         SET "status" = 'CANCELLED',
             "cancelledAt" = (clock_timestamp() AT TIME ZONE 'UTC'),
             "cancelledById" = ${input.cancelledById},
             "cancellationReason" = ${input.reason},
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id}
         AND "status" IN ('ADMIN_CREATED', 'DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'CLAIMED')
   RETURNING "id"`;
    return rows.length === 1;
  }
}
