import type { AttachmentStatus, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

/** #112: a University Supervisor can be assigned (or replaced) while the attachment is not terminal. */
export const ASSIGNABLE_STATUSES = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"] as const;

const adminInclude = {
  organization: { select: { id: true, name: true } },
  student: {
    select: {
      id: true,
      registrationNumber: true,
      university: true,
      faculty: true,
      department: true,
      course: true,
      yearOfStudy: true,
      user: { select: { name: true, email: true } },
    },
  },
  organizationSupervisor: { select: { id: true, user: { select: { name: true } } } },
  universitySupervisor: { select: { id: true, staffId: true, title: true, user: { select: { name: true } } } },
  terminationRecord: {
    select: {
      initiatedByType: true,
      terminatedAt: true,
      reasonDescription: true,
      clearanceGrantedAt: true,
      reasonCategory: { select: { id: true, code: true, name: true } },
    },
  },
} as const;

const studentInclude = {
  organization: { select: { id: true, name: true } },
  organizationSupervisor: { select: { user: { select: { name: true } } } },
  universitySupervisor: { select: { user: { select: { name: true } } } },
} as const;

export type AdminAttachmentRecord = Prisma.AttachmentGetPayload<{ include: typeof adminInclude }>;
export type StudentAttachmentRecord = Prisma.AttachmentGetPayload<{ include: typeof studentInclude }>;

export interface AdminAttachmentFilter {
  status?: AttachmentStatus;
  studentId?: string;
  organizationId?: string;
  universitySupervisorId?: string;
  unassigned?: boolean;
  limit: number;
  cursor?: string;
}

export interface StudentAttachmentFilter {
  status?: AttachmentStatus;
  limit: number;
  cursor?: string;
}

export interface AttachmentRepository {
  /** FOR UPDATE on the attachment row. */
  lockById(tx: Tx, id: string): Promise<AdminAttachmentRecord | null>;
  findAdminById(tx: Tx, id: string): Promise<AdminAttachmentRecord | null>;
  listAdmin(tx: Tx, filter: AdminAttachmentFilter): Promise<AdminAttachmentRecord[]>;
  findOwned(tx: Tx, studentId: string, id: string): Promise<StudentAttachmentRecord | null>;
  listOwned(tx: Tx, studentId: string, filter: StudentAttachmentFilter): Promise<StudentAttachmentRecord[]>;
  /**
   * FOR SHARE on the supervisor's user row, so a concurrent deactivation waits for this transaction.
   * Returns null if the profile does not exist.
   */
  lockUniversitySupervisorForShare(
    tx: Tx,
    profileId: string,
  ): Promise<{ userStatus: string; hasRole: boolean } | null>;
  /** Conditional on the attachment still being non-terminal. */
  assignUniversitySupervisor(tx: Tx, input: { id: string; profileId: string }): Promise<boolean>;
}

export class PrismaAttachmentRepository implements AttachmentRepository {
  async lockById(tx: Tx, id: string): Promise<AdminAttachmentRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR UPDATE`;
    return locked.length === 0 ? null : this.findAdminById(tx, id);
  }

  async findAdminById(tx: Tx, id: string): Promise<AdminAttachmentRecord | null> {
    return tx.attachment.findUnique({ where: { id }, include: adminInclude });
  }

  async listAdmin(tx: Tx, filter: AdminAttachmentFilter): Promise<AdminAttachmentRecord[]> {
    return tx.attachment.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.studentId ? { studentId: filter.studentId } : {}),
        ...(filter.organizationId ? { organizationId: filter.organizationId } : {}),
        ...(filter.unassigned
          ? { universitySupervisorId: null }
          : filter.universitySupervisorId
            ? { universitySupervisorId: filter.universitySupervisorId }
            : {}),
      },
      include: adminInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: filter.limit,
      ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    });
  }

  async findOwned(tx: Tx, studentId: string, id: string): Promise<StudentAttachmentRecord | null> {
    return tx.attachment.findFirst({ where: { id, studentId }, include: studentInclude });
  }

  async listOwned(tx: Tx, studentId: string, filter: StudentAttachmentFilter): Promise<StudentAttachmentRecord[]> {
    return tx.attachment.findMany({
      where: { studentId, ...(filter.status ? { status: filter.status } : {}) },
      include: studentInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: filter.limit,
      ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    });
  }

  async lockUniversitySupervisorForShare(
    tx: Tx,
    profileId: string,
  ): Promise<{ userStatus: string; hasRole: boolean } | null> {
    const rows = await tx.$queryRaw<{ userStatus: string; hasRole: boolean }[]>`
      SELECT u.status::text AS "userStatus",
             EXISTS (SELECT 1 FROM user_roles ur
                      WHERE ur."userId" = u.id AND ur.role = 'UNIVERSITY_SUPERVISOR') AS "hasRole"
        FROM university_supervisor_profiles p
        JOIN users u ON u.id = p."userId"
       WHERE p.id = ${profileId}
         FOR SHARE OF u`;
    return rows[0] ?? null;
  }

  async assignUniversitySupervisor(tx: Tx, input: { id: string; profileId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachments
         SET "universitySupervisorId" = ${input.profileId},
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id}
         AND "status" IN ('CONFIRMED', 'ACTIVE', 'COMPLETION_PENDING')
   RETURNING "id"`;
    return rows.length === 1;
  }
}
