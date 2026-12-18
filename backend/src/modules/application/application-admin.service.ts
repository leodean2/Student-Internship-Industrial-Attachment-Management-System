import type { ApplicationStatus } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { isUniqueViolation } from "../../shared/db/errors";
import { Errors } from "../../shared/errors";
import { canAcceptApplications } from "../organization/organization-eligibility";
import type { ReapplicationClearanceGate } from "../attachment-termination/termination.clearance";
import type { NotificationEmitter } from "../notification/notification.service";
import {
  ADMIN_CANCELLABLE_STATUSES,
  type AdminApplicationListQuery,
  type AdminApplicationRecord,
  type ApplicationAdminRepository,
} from "./application-admin.repository";
import type { AdminCancelInput, AdminCreateInput, AdminRejectInput } from "./application-admin.validation";

export interface ApplicationAdminServiceDeps {
  repo: ApplicationAdminRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  clearance: ReapplicationClearanceGate;
  notifications: NotificationEmitter;
}

export function toAdminApplicationView(record: AdminApplicationRecord) {
  return {
    id: record.id,
    status: record.status,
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
      expectedGraduation: record.student.expectedGraduation,
    },
    organization: { id: record.organization.id, name: record.organization.name },
    createdById: record.createdById,
    studentAcknowledgedAt: record.studentAcknowledgedAt,
    reviewedById: record.reviewedById,
    reviewedAt: record.reviewedAt,
    rejectionReason: record.rejectionReason,
    claimedBySupervisorId: record.claimedBySupervisorId,
    claimedAt: record.claimedAt,
    declineReason: record.declineReason,
    declinedAt: record.declinedAt,
    cancelledById: record.cancelledById,
    cancelledAt: record.cancelledAt,
    cancellationReason: record.cancellationReason,
    attachmentId: record.attachment?.id ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
export type AdminApplicationView = ReturnType<typeof toAdminApplicationView>;

const NOT_FOUND = "Application not found.";
const CHANGED = "This application was changed by someone else. Reload and try again.";
const IN_PROGRESS = "This student already has an application in progress.";
const ATTACHMENT_IN_PROGRESS = "This student already has an attachment in progress.";
const CLEARANCE_REQUIRED = "This student must be cleared by an administrator before a new application can be created.";

export class ApplicationAdminService {
  constructor(private readonly deps: ApplicationAdminServiceDeps) {}

  async create(actor: ActorContext, input: AdminCreateInput): Promise<AdminApplicationView> {
    this.assertAdmin(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    try {
      return await runTx(async (tx) => {
        const student = await repo.lockStudentForShare(tx, input.studentId);
        if (!student) throw Errors.validation([{ path: "studentId", message: "Student not found." }]);
        if (student.userStatus !== "ACTIVE") throw Errors.conflict("This student account is not active.");

        const organization = await repo.lockOrganizationForShare(tx, input.organizationId);
        if (!organization) throw Errors.validation([{ path: "organizationId", message: "Organization not found." }]);
        if (!canAcceptApplications(organization)) {
          throw Errors.conflict(`Cannot create an application for an organization that is ${organization.status}.`);
        }

        if (await repo.findUnresolvedIdForStudent(tx, input.studentId)) throw Errors.conflict(IN_PROGRESS);
        if (await repo.hasNonTerminalAttachment(tx, input.studentId)) throw Errors.conflict(ATTACHMENT_IN_PROGRESS);
        if (await this.deps.clearance.hasUnclearedTermination(tx, input.studentId)) {
          throw Errors.conflict(CLEARANCE_REQUIRED);
        }

        const created = await repo.insertAdminCreated(tx, {
          studentId: input.studentId,
          organizationId: input.organizationId,
          createdById: actor.userId,
        });
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "APPLICATION_CREATED",
          targetType: "AttachmentApplication",
          targetId: created.id,
          metadata: { toStatus: "ADMIN_CREATED", organizationId: input.organizationId, studentId: input.studentId },
        });
        const studentUserId = await notifications.studentUserId(tx, input.studentId);
        if (!studentUserId) throw new Error("Student profile is missing its user.");
        await notifications.emit(tx, "APPLICATION_ADMIN_CREATED", {
          recipientUserIds: [studentUserId],
          actorUserId: actor.userId,
          entityId: created.id,
        });
        return toAdminApplicationView(created);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw Errors.conflict(IN_PROGRESS);
      throw error;
    }
  }

  async list(actor: ActorContext, query: AdminApplicationListQuery): Promise<AdminApplicationView[]> {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => (await this.deps.repo.list(tx, query)).map(toAdminApplicationView));
  }

  async get(actor: ActorContext, id: string): Promise<AdminApplicationView> {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => toAdminApplicationView(await this.load(tx, id)));
  }

  async approve(actor: ActorContext, id: string): Promise<AdminApplicationView> {
    this.assertAdmin(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const row = await this.lockOrThrow(tx, id);
      if (row.status !== "UNDER_REVIEW") throw Errors.conflict(`Cannot approve an application that is ${row.status}.`);
      if (!(await repo.approve(tx, { id, reviewerId: actor.userId }))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_APPROVED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromStatus: "UNDER_REVIEW", toStatus: "APPROVED" },
      });
      await notifications.emit(tx, "APPLICATION_APPROVED", {
        recipientUserIds: await notifications.organizationSupervisorUserIds(tx, row.organizationId),
        actorUserId: actor.userId,
        entityId: id,
      });
      return toAdminApplicationView(await this.load(tx, id));
    });
  }

  async reject(actor: ActorContext, id: string, input: AdminRejectInput): Promise<AdminApplicationView> {
    this.assertAdmin(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const row = await this.lockOrThrow(tx, id);
      if (row.status !== "UNDER_REVIEW") throw Errors.conflict(`Cannot reject an application that is ${row.status}.`);
      if (!(await repo.reject(tx, { id, reviewerId: actor.userId, reason: input.reason }))) {
        throw Errors.conflict(CHANGED);
      }
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_REJECTED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromStatus: "UNDER_REVIEW", toStatus: "REJECTED" },
      });
      const studentUserId = await notifications.studentUserId(tx, row.studentId);
      if (!studentUserId) throw new Error("Student profile is missing its user.");
      await notifications.emit(tx, "APPLICATION_REJECTED", {
        recipientUserIds: [studentUserId],
        actorUserId: actor.userId,
        entityId: id,
      });
      return toAdminApplicationView(await this.load(tx, id));
    });
  }

  async cancel(actor: ActorContext, id: string, input: AdminCancelInput): Promise<AdminApplicationView> {
    this.assertAdmin(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const row = await this.lockOrThrow(tx, id);
      if (!(ADMIN_CANCELLABLE_STATUSES as readonly ApplicationStatus[]).includes(row.status)) {
        throw Errors.conflict(`Cannot cancel an application that is ${row.status}.`);
      }
      if (!(await repo.cancel(tx, { id, cancelledById: actor.userId, reason: input.reason }))) {
        throw Errors.conflict(CHANGED);
      }
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_CANCELLED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromStatus: row.status, toStatus: "CANCELLED", cancelledBy: "ADMIN" },
      });
      const studentUserId = await notifications.studentUserId(tx, row.studentId);
      if (!studentUserId) throw new Error("Student profile is missing its user.");
      await notifications.emit(tx, "APPLICATION_ADMIN_CANCELLED", {
        recipientUserIds: [studentUserId],
        actorUserId: actor.userId,
        entityId: id,
      });
      return toAdminApplicationView(await this.load(tx, id));
    });
  }

  private async lockOrThrow(tx: Tx, id: string): Promise<AdminApplicationRecord> {
    const row = await this.deps.repo.lockById(tx, id);
    if (!row) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private async load(tx: Tx, id: string): Promise<AdminApplicationRecord> {
    const row = await this.deps.repo.findById(tx, id);
    if (!row) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
