import type { AttachmentStatus } from "@prisma/client";
import { dbClockNow } from "../../infrastructure/db-clock";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import { attachmentDateIssues } from "../application/application-org.dates";
import type { AuditRepository } from "../audit/audit.repository";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { NotificationEmitter } from "../notification/notification.service";
import { PROFILE_FIELDS, type CorrectionRepository, type ProfileChanges } from "./correction.repository";
import type {
  AttachmentDatesCorrectionInput,
  OrganizationCorrectionInput,
  OrganizationSupervisorCorrectionInput,
  ProfileCorrectionInput,
} from "./correction.validation";

export interface CorrectionServiceDeps {
  repo: CorrectionRepository;
  audit: Pick<AuditRepository, "record">;
  notifications: NotificationEmitter;
  runTx: TxRunner;
  now?: (tx: Tx) => Promise<Date>;
}

const REASSIGNABLE: readonly AttachmentStatus[] = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"];
const CHANGED = "This record was changed by someone else. Reload and try again.";
const SUPERVISOR_INVALID = "The new supervisor must be an active supervisor of this attachment's organization.";

const sameValue = (a: unknown, b: unknown): boolean =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

export class CorrectionService {
  private readonly now: (tx: Tx) => Promise<Date>;

  constructor(private readonly deps: CorrectionServiceDeps) {
    this.now = deps.now ?? dbClockNow;
  }

  async correctStudentProfile(actor: ActorContext, profileId: string, input: ProfileCorrectionInput) {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const profile = await repo.lockStudentProfile(tx, profileId);
      if (!profile) throw Errors.notFound("Student profile not found.");
      if (profile.registrationStatus !== "CONFIRMED") {
        throw Errors.conflict("Only a confirmed student's profile can be corrected.");
      }

      const changes: Record<string, unknown> = {};
      const changedFields: string[] = [];
      for (const field of PROFILE_FIELDS) {
        const next = input.changes[field];
        if (next === undefined) continue;
        if (!sameValue(next, profile[field])) {
          changes[field] = next;
          changedFields.push(field);
        }
      }
      if (changedFields.length === 0) return { id: profileId, changedFields: [] as string[] };

      await repo.updateStudentProfile(tx, profileId, changes as ProfileChanges);
      const fields = [...changedFields].sort();
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "STUDENT_PROFILE_CORRECTED",
        targetType: "StudentProfile",
        targetId: profileId,
        metadata: { fields, reason: input.reason },
      });
      return { id: profileId, changedFields: fields };
    });
  }

  async correctOrganizationName(actor: ActorContext, organizationId: string, input: OrganizationCorrectionInput) {
    this.assertAdmin(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const organization = await repo.lockOrganization(tx, organizationId);
      if (!organization) throw Errors.notFound("Organization not found.");
      if (organization.name === input.name) return { id: organizationId, changedFields: [] as string[] };

      await repo.updateOrganizationName(tx, organizationId, input.name);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ORGANIZATION_CORRECTED",
        targetType: "Organization",
        targetId: organizationId,
        metadata: { fields: ["name"], reason: input.reason },
      });
      return { id: organizationId, changedFields: ["name"] };
    });
  }

  async correctAttachmentDates(actor: ActorContext, attachmentId: string, input: AttachmentDatesCorrectionInput) {
    this.assertAdmin(actor);
    const { repo, audit, notifications, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachment(tx, attachmentId);
      if (!attachment) throw Errors.notFound("Attachment not found.");
      if (attachment.status !== "CONFIRMED") {
        throw Errors.conflict(`Dates can only be corrected while the attachment is CONFIRMED (it is ${attachment.status}).`);
      }
      if ((await repo.countWeeklyLogs(tx, attachmentId)) > 0) {
        throw Errors.conflict("This attachment already has weekly logs, so its dates cannot be corrected.");
      }

      const changedFields: string[] = [];
      if (attachment.startDate.getTime() !== input.startDate.getTime()) changedFields.push("startDate");
      if (attachment.endDate.getTime() !== input.endDate.getTime()) changedFields.push("endDate");
      if (changedFields.length === 0) return { id: attachmentId, changedFields };

      const issues = attachmentDateIssues(input.startDate, input.endDate, await this.now(tx));
      if (issues.length > 0) throw Errors.validation(issues);

      if (!(await repo.updateAttachmentDates(tx, {
        id: attachmentId,
        startDate: input.startDate,
        endDate: input.endDate,
      }))) {
        throw Errors.conflict(CHANGED);
      }
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ATTACHMENT_DATES_CORRECTED",
        targetType: "Attachment",
        targetId: attachmentId,
        metadata: { fields: changedFields, reason: input.reason },
      });
      const parties = await notifications.attachmentParties(tx, attachmentId);
      if (!parties) throw new Error("Attachment is missing notification parties after a date correction.");
      await notifications.emit(tx, "ATTACHMENT_DATES_CORRECTED", {
        recipientUserIds: [
          parties.studentUserId,
          parties.organizationSupervisorUserId,
          ...(parties.universitySupervisorUserId ? [parties.universitySupervisorUserId] : []),
        ],
        actorUserId: actor.userId,
        entityId: attachmentId,
      });
      return { id: attachmentId, changedFields };
    });
  }

  async reassignOrganizationSupervisor(
    actor: ActorContext,
    attachmentId: string,
    input: OrganizationSupervisorCorrectionInput,
  ) {
    this.assertAdmin(actor);
    const { repo, audit, notifications, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachment(tx, attachmentId);
      if (!attachment) throw Errors.notFound("Attachment not found.");
      if (!REASSIGNABLE.includes(attachment.status)) {
        throw Errors.conflict(`Cannot reassign the organization supervisor while the attachment is ${attachment.status}.`);
      }
      if (attachment.organizationSupervisorId === input.organizationSupervisorProfileId) {
        throw Errors.conflict("This supervisor is already assigned to the attachment.");
      }

      const target = await repo.lockSupervisorProfileForShare(tx, input.organizationSupervisorProfileId);
      if (!target || target.organizationId !== attachment.organizationId || target.userStatus !== "ACTIVE") {
        throw Errors.validation([{ path: "organizationSupervisorProfileId", message: SUPERVISOR_INVALID }]);
      }

      const parties = await notifications.attachmentParties(tx, attachmentId);
      if (!parties) throw new Error("Attachment is missing notification parties before reassignment.");
      if (!(await repo.reassignOrganizationSupervisor(tx, { id: attachmentId, profileId: target.id }))) {
        throw Errors.conflict(CHANGED);
      }
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ATTACHMENT_ORG_SUPERVISOR_REASSIGNED",
        targetType: "Attachment",
        targetId: attachmentId,
        metadata: {
          fromSupervisorProfileId: attachment.organizationSupervisorId,
          toSupervisorProfileId: target.id,
          reason: input.reason,
        },
      });
      await notifications.emit(tx, "ORGANIZATION_SUPERVISOR_REMOVED", {
        recipientUserIds: [parties.organizationSupervisorUserId],
        actorUserId: actor.userId,
        entityId: attachmentId,
      });
      await notifications.emit(tx, "ORGANIZATION_SUPERVISOR_ASSIGNED", {
        recipientUserIds: [target.userId],
        actorUserId: actor.userId,
        entityId: attachmentId,
      });
      return { id: attachmentId, organizationSupervisorProfileId: target.id };
    });
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
