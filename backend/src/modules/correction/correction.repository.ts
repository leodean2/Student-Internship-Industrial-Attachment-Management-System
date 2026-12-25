import type { AttachmentStatus, RegistrationStatus } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

export const PROFILE_FIELDS = [
  "university",
  "faculty",
  "department",
  "course",
  "yearOfStudy",
  "phone",
  "expectedGraduation",
] as const;

export interface StudentProfileForCorrection {
  id: string;
  registrationStatus: RegistrationStatus;
  university: string | null;
  faculty: string | null;
  department: string | null;
  course: string | null;
  yearOfStudy: number | null;
  phone: string | null;
  expectedGraduation: Date | null;
}
export type ProfileChanges = Partial<Omit<StudentProfileForCorrection, "id" | "registrationStatus">>;

export interface AttachmentForCorrection {
  id: string;
  status: AttachmentStatus;
  organizationId: string;
  organizationSupervisorId: string;
  startDate: Date;
  endDate: Date;
}

export interface SupervisorProfileForAssignment {
  id: string;
  organizationId: string;
  userId: string;
  userStatus: string;
}

export interface CorrectionRepository {
  lockStudentProfile(tx: Tx, id: string): Promise<StudentProfileForCorrection | null>;
  updateStudentProfile(tx: Tx, id: string, changes: ProfileChanges): Promise<void>;
  lockOrganization(tx: Tx, id: string): Promise<{ id: string; name: string } | null>;
  updateOrganizationName(tx: Tx, id: string, name: string): Promise<void>;
  lockAttachment(tx: Tx, id: string): Promise<AttachmentForCorrection | null>;
  countWeeklyLogs(tx: Tx, attachmentId: string): Promise<number>;
  updateAttachmentDates(tx: Tx, input: { id: string; startDate: Date; endDate: Date }): Promise<boolean>;
  lockSupervisorProfileForShare(tx: Tx, profileId: string): Promise<SupervisorProfileForAssignment | null>;
  reassignOrganizationSupervisor(tx: Tx, input: { id: string; profileId: string }): Promise<boolean>;
}

export class PrismaCorrectionRepository implements CorrectionRepository {
  async lockStudentProfile(tx: Tx, id: string): Promise<StudentProfileForCorrection | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM student_profiles WHERE "id" = ${id} FOR UPDATE`;
    if (locked.length === 0) return null;
    return tx.studentProfile.findUnique({
      where: { id },
      select: {
        id: true,
        registrationStatus: true,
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

  async updateStudentProfile(tx: Tx, id: string, changes: ProfileChanges): Promise<void> {
    await tx.studentProfile.update({ where: { id }, data: changes });
  }

  async lockOrganization(tx: Tx, id: string): Promise<{ id: string; name: string } | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM organizations WHERE "id" = ${id} FOR UPDATE`;
    if (locked.length === 0) return null;
    return tx.organization.findUnique({ where: { id }, select: { id: true, name: true } });
  }

  async updateOrganizationName(tx: Tx, id: string, name: string): Promise<void> {
    await tx.organization.update({ where: { id }, data: { name } });
  }

  async lockAttachment(tx: Tx, id: string): Promise<AttachmentForCorrection | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM attachments WHERE "id" = ${id} FOR UPDATE`;
    if (locked.length === 0) return null;
    return tx.attachment.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        organizationId: true,
        organizationSupervisorId: true,
        startDate: true,
        endDate: true,
      },
    });
  }

  async countWeeklyLogs(tx: Tx, attachmentId: string): Promise<number> {
    return tx.weeklyLog.count({ where: { attachmentId } });
  }

  async updateAttachmentDates(tx: Tx, input: { id: string; startDate: Date; endDate: Date }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachments
         SET "startDate" = ${input.startDate},
             "endDate" = ${input.endDate},
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id} AND "status" = 'CONFIRMED'
   RETURNING "id"`;
    return rows.length === 1;
  }

  async lockSupervisorProfileForShare(tx: Tx, profileId: string): Promise<SupervisorProfileForAssignment | null> {
    const rows = await tx.$queryRaw<SupervisorProfileForAssignment[]>`
      SELECT p."id", p."organizationId", p."userId", u."status"::text AS "userStatus"
        FROM organization_supervisor_profiles p
        JOIN users u ON u."id" = p."userId"
       WHERE p."id" = ${profileId}
         FOR SHARE OF u`;
    return rows[0] ?? null;
  }

  async reassignOrganizationSupervisor(tx: Tx, input: { id: string; profileId: string }): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE attachments
         SET "organizationSupervisorId" = ${input.profileId},
             "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${input.id} AND "status" IN ('CONFIRMED', 'ACTIVE', 'COMPLETION_PENDING')
   RETURNING "id"`;
    return rows.length === 1;
  }
}
