import type { AttachmentStatus, TerminationInitiator } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { isUniqueViolation } from "../../shared/db/errors";
import { Errors } from "../../shared/errors";
import {
  TERMINABLE_STATUSES,
  type AdminTerminationFilter,
  type AdminTerminationRecord,
  type AttachmentForTermination,
  type TerminationRepository,
} from "./termination.repository";
import type { TerminateInput } from "./termination.validation";
import type { NotificationEmitter } from "../notification/notification.service";

export interface TerminationServiceDeps {
  repo: TerminationRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  notifications: NotificationEmitter;
}

export function toAdminTerminationView(record: AdminTerminationRecord) {
  return {
    id: record.id,
    attachmentId: record.attachmentId,
    attachmentStatus: record.attachment.status,
    student: {
      id: record.attachment.student.id,
      name: record.attachment.student.user.name,
      registrationNumber: record.attachment.student.registrationNumber,
    },
    organizationName: record.attachment.organization.name,
    reasonCategory: record.reasonCategory,
    initiatedByType: record.initiatedByType,
    initiatedByUserId: record.initiatedByUserId,
    reasonDescription: record.reasonDescription,
    terminatedAt: record.terminatedAt,
    requiresClearance: record.reasonCategory.requiresAdminClearanceForReapplication,
    clearanceGrantedAt: record.clearanceGrantedAt,
    clearanceGrantedByAdminId: record.clearanceGrantedByAdminId,
  };
}
export type AdminTerminationView = ReturnType<typeof toAdminTerminationView>;

export interface TerminationOutcome {
  attachmentId: string;
  status: "ENDED_EARLY";
  initiatedByType: TerminationInitiator;
  terminatedAt: Date;
  requiresAdminClearanceForReapplication: boolean;
}

const NOT_FOUND = "Attachment not found.";
const CHANGED = "This attachment was changed by someone else. Reload and try again.";

export class TerminationService {
  constructor(private readonly deps: TerminationServiceDeps) {}

  async terminate(actor: ActorContext, input: TerminateInput): Promise<TerminationOutcome> {
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachment(tx, input.attachmentId);
      const initiatedByType = attachment ? this.initiatorOf(actor, attachment) : null;
      if (!attachment || !initiatedByType) throw Errors.notFound(NOT_FOUND);
      if (!(TERMINABLE_STATUSES as readonly AttachmentStatus[]).includes(attachment.status)) {
        throw Errors.conflict(`Cannot terminate an attachment that is ${attachment.status}.`);
      }

      const category = await repo.lockCategoryForShare(tx, input.reasonCategoryId);
      if (!category || !category.isActive) {
        throw Errors.validation([{ path: "reasonCategoryId", message: "Unknown or inactive termination reason." }]);
      }

      let record: { id: string; terminatedAt: Date };
      try {
        record = await repo.insertTermination(tx, {
          attachmentId: attachment.id,
          reasonCategoryId: category.id,
          initiatedByUserId: actor.userId,
          initiatedByType,
          reasonDescription: input.reasonDescription,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw Errors.conflict("This attachment has already been terminated.");
        throw error;
      }
      if (!(await repo.markEndedEarly(tx, attachment.id))) throw Errors.conflict(CHANGED);

      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ATTACHMENT_TERMINATED",
        targetType: "Attachment",
        targetId: attachment.id,
        metadata: {
          fromStatus: attachment.status,
          toStatus: "ENDED_EARLY",
          initiatedByType,
          reasonCategoryId: category.id,
          requiresAdminClearanceForReapplication: category.requiresAdminClearanceForReapplication,
        },
      });
      const parties = await notifications.attachmentParties(tx, attachment.id);
      await notifications.emit(tx, "ATTACHMENT_TERMINATED", {
        recipientUserIds: parties
          ? [
              parties.studentUserId,
              parties.organizationSupervisorUserId,
              ...(parties.universitySupervisorUserId ? [parties.universitySupervisorUserId] : []),
            ]
          : [],
        actorUserId: actor.userId,
        entityId: attachment.id,
      });
      if (category.requiresAdminClearanceForReapplication) {
        await notifications.emit(tx, "ATTACHMENT_CLEARANCE_REQUIRED", {
          recipientUserIds: await notifications.adminUserIds(tx),
          actorUserId: actor.userId,
          entityId: attachment.id,
          dedupeKey: attachment.id,
        });
      }
      return {
        attachmentId: attachment.id,
        status: "ENDED_EARLY",
        initiatedByType,
        terminatedAt: record.terminatedAt,
        requiresAdminClearanceForReapplication: category.requiresAdminClearanceForReapplication,
      };
    });
  }

  async grantClearance(actor: ActorContext, attachmentId: string): Promise<AdminTerminationView> {
    this.assertAdmin(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const termination = await repo.lockTermination(tx, attachmentId);
      if (!termination) throw Errors.notFound("Termination not found.");
      if (!termination.requiresClearance) throw Errors.conflict("This termination does not require clearance.");
      if (termination.clearanceGrantedAt !== null) throw Errors.conflict("Clearance has already been granted.");

      if (!(await repo.grantClearance(tx, { attachmentId, adminId: actor.userId }))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ATTACHMENT_CLEARANCE_GRANTED",
        targetType: "Attachment",
        targetId: attachmentId,
        metadata: { reasonCategoryId: termination.reasonCategoryId },
      });
      const parties = await notifications.attachmentParties(tx, attachmentId);
      await notifications.emit(tx, "ATTACHMENT_CLEARANCE_GRANTED", {
        recipientUserIds: parties ? [parties.studentUserId] : [],
        actorUserId: actor.userId,
        entityId: attachmentId,
      });
      const fresh = await repo.findAdminByAttachmentId(tx, attachmentId);
      if (!fresh) throw Errors.notFound("Termination not found.");
      return toAdminTerminationView(fresh);
    });
  }

  async listAdmin(actor: ActorContext, filter: AdminTerminationFilter): Promise<AdminTerminationView[]> {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => (await this.deps.repo.listAdmin(tx, filter)).map(toAdminTerminationView));
  }

  private initiatorOf(actor: ActorContext, attachment: AttachmentForTermination): TerminationInitiator | null {
    if (hasRole(actor, "ADMIN")) return "UNIVERSITY";
    if (hasRole(actor, "STUDENT") && actor.profileIds.student === attachment.studentId) return "STUDENT";
    if (
      hasRole(actor, "ORGANIZATION_SUPERVISOR") &&
      actor.profileIds.organizationSupervisor.some((profile) => profile.profileId === attachment.organizationSupervisorId)
    ) {
      return "ORGANIZATION";
    }
    if (
      hasRole(actor, "UNIVERSITY_SUPERVISOR") &&
      attachment.universitySupervisorId !== null &&
      actor.profileIds.universitySupervisor === attachment.universitySupervisorId
    ) {
      return "UNIVERSITY";
    }
    return null;
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
