import type { AttachmentStatus } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import {
  ASSIGNABLE_STATUSES,
  type AdminAttachmentFilter,
  type AdminAttachmentRecord,
  type AttachmentRepository,
  type StudentAttachmentFilter,
  type StudentAttachmentRecord,
} from "./attachment.repository";
import type { AssignSupervisorInput } from "./attachment.validation";
import type { NotificationEmitter } from "../notification/notification.service";

export interface AttachmentServiceDeps {
  repo: AttachmentRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  notifications: NotificationEmitter;
}

/** What an Admin sees: student identity and academics (no phone), supervisors, and the termination summary. */
export function toAdminAttachmentView(record: AdminAttachmentRecord) {
  return {
    id: record.id,
    status: record.status,
    outcome: record.outcome,
    startDate: record.startDate,
    endDate: record.endDate,
    reportingPeriodLengthDays: record.reportingPeriodLengthDays,
    applicationId: record.applicationId,
    previousAttachmentId: record.previousAttachmentId,
    student: {
      id: record.student.id,
      name: record.student.user.name,
      email: record.student.user.email,
      registrationNumber: record.student.registrationNumber,
      university: record.student.university,
      faculty: record.student.faculty,
      department: record.student.department,
      course: record.student.course,
      yearOfStudy: record.student.yearOfStudy,
    },
    organization: { id: record.organization.id, name: record.organization.name },
    organizationSupervisor: { id: record.organizationSupervisor.id, name: record.organizationSupervisor.user.name },
    universitySupervisor: record.universitySupervisor
      ? {
          id: record.universitySupervisor.id,
          name: record.universitySupervisor.user.name,
          staffId: record.universitySupervisor.staffId,
          title: record.universitySupervisor.title,
        }
      : null,
    termination: record.terminationRecord
      ? {
          initiatedByType: record.terminationRecord.initiatedByType,
          terminatedAt: record.terminationRecord.terminatedAt,
          reasonCategory: record.terminationRecord.reasonCategory,
          reasonDescription: record.terminationRecord.reasonDescription,
          clearanceGrantedAt: record.terminationRecord.clearanceGrantedAt,
        }
      : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
export type AdminAttachmentView = ReturnType<typeof toAdminAttachmentView>;

/** What a student sees of their own attachment: supervisor names only, no contact details or ids. */
export function toStudentAttachmentView(record: StudentAttachmentRecord) {
  return {
    id: record.id,
    status: record.status,
    outcome: record.outcome,
    startDate: record.startDate,
    endDate: record.endDate,
    reportingPeriodLengthDays: record.reportingPeriodLengthDays,
    applicationId: record.applicationId,
    previousAttachmentId: record.previousAttachmentId,
    organization: { id: record.organization.id, name: record.organization.name },
    organizationSupervisorName: record.organizationSupervisor.user.name,
    universitySupervisorName: record.universitySupervisor?.user.name ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
export type StudentAttachmentView = ReturnType<typeof toStudentAttachmentView>;

const NOT_FOUND = "Attachment not found.";
const CHANGED = "This attachment was changed by someone else. Reload and try again.";

export class AttachmentService {
  constructor(private readonly deps: AttachmentServiceDeps) {}

  async listAdmin(actor: ActorContext, filter: AdminAttachmentFilter): Promise<AdminAttachmentView[]> {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => (await this.deps.repo.listAdmin(tx, filter)).map(toAdminAttachmentView));
  }

  async getAdmin(actor: ActorContext, id: string): Promise<AdminAttachmentView> {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => toAdminAttachmentView(await this.loadAdmin(tx, id)));
  }

  /**
   * #112: Admin assigns or replaces the University Supervisor on a non-terminal attachment.
   * Lock order: attachment row (FOR UPDATE), then the supervisor's user row (FOR SHARE).
   */
  async assignUniversitySupervisor(
    actor: ActorContext,
    id: string,
    input: AssignSupervisorInput,
  ): Promise<AdminAttachmentView> {
    this.assertAdmin(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const row = await repo.lockById(tx, id);
      if (!row) throw Errors.notFound(NOT_FOUND);
      if (!(ASSIGNABLE_STATUSES as readonly AttachmentStatus[]).includes(row.status)) {
        throw Errors.conflict(`Cannot assign a supervisor to an attachment that is ${row.status}.`);
      }
      if (row.universitySupervisorId === input.universitySupervisorId) return toAdminAttachmentView(row);

      const supervisor = await repo.lockUniversitySupervisorForShare(tx, input.universitySupervisorId);
      if (!supervisor) {
        throw Errors.validation([{ path: "universitySupervisorId", message: "University supervisor not found." }]);
      }
      if (supervisor.userStatus !== "ACTIVE" || !supervisor.hasRole) {
        throw Errors.conflict("This university supervisor account is not active.");
      }

      if (!(await repo.assignUniversitySupervisor(tx, { id, profileId: input.universitySupervisorId }))) {
        throw Errors.conflict(CHANGED);
      }
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ATTACHMENT_SUPERVISOR_ASSIGNED",
        targetType: "Attachment",
        targetId: id,
        metadata: {
          fromSupervisorId: row.universitySupervisorId,
          toSupervisorId: input.universitySupervisorId,
          status: row.status,
        },
      });
      const parties = await notifications.attachmentParties(tx, id);
      if (!parties) throw new Error("Attachment is missing notification parties after supervisor assignment.");
      await notifications.emit(tx, "UNIVERSITY_SUPERVISOR_ASSIGNED", {
        recipientUserIds: [parties.studentUserId, parties.universitySupervisorUserId].filter(
          (userId): userId is string => userId !== null,
        ),
        actorUserId: actor.userId,
        entityId: id,
      });
      return toAdminAttachmentView(await this.loadAdmin(tx, id));
    });
  }

  async listMine(actor: ActorContext, filter: StudentAttachmentFilter): Promise<StudentAttachmentView[]> {
    const studentId = this.studentIdOf(actor);
    return this.deps.runTx(async (tx) =>
      (await this.deps.repo.listOwned(tx, studentId, filter)).map(toStudentAttachmentView),
    );
  }

  /** Another student's attachment and a missing one are indistinguishable: both 404. */
  async getMine(actor: ActorContext, id: string): Promise<StudentAttachmentView> {
    const studentId = this.studentIdOf(actor);
    return this.deps.runTx(async (tx) => {
      const row = await this.deps.repo.findOwned(tx, studentId, id);
      if (!row) throw Errors.notFound(NOT_FOUND);
      return toStudentAttachmentView(row);
    });
  }

  private async loadAdmin(tx: Tx, id: string): Promise<AdminAttachmentRecord> {
    const row = await this.deps.repo.findAdminById(tx, id);
    if (!row) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }

  private studentIdOf(actor: ActorContext): string {
    const studentId = actor.profileIds.student;
    if (!hasRole(actor, "STUDENT") || !studentId) throw Errors.forbidden();
    return studentId;
  }
}
