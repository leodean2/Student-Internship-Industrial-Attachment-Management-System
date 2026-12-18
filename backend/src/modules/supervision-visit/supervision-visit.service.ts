import type { AttachmentStatus, SupervisionVisit } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { AcknowledgeVisitInput, CreateVisitInput } from "./supervision-visit.validation";
import type { AttachmentForVisit, SupervisionVisitRepository } from "./supervision-visit.repository";
import type { NotificationEmitter } from "../notification/notification.service";

export interface SupervisionVisitServiceDeps {
  repo: SupervisionVisitRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  notifications: NotificationEmitter;
}

const CREATABLE_ATTACHMENT_STATUSES: readonly AttachmentStatus[] = ["ACTIVE", "COMPLETION_PENDING"];
const ATTACHMENT_NOT_FOUND = "Attachment not found.";
const VISIT_NOT_FOUND = "Supervision visit not found.";
const CHANGED = "This supervision visit was changed by someone else. Reload and try again.";

export function toSupervisionVisitView(visit: SupervisionVisit) {
  return {
    id: visit.id,
    attachmentId: visit.attachmentId,
    visitDate: visit.visitDate,
    visitType: visit.visitType,
    summary: visit.summary,
    observations: visit.observations,
    recommendations: visit.recommendations,
    studentAcknowledgedAt: visit.studentAcknowledgedAt,
    studentComment: visit.studentComment,
    createdAt: visit.createdAt,
  };
}
export type SupervisionVisitView = ReturnType<typeof toSupervisionVisitView>;

export class SupervisionVisitService {
  constructor(private readonly deps: SupervisionVisitServiceDeps) {}

  async create(
    actor: ActorContext,
    attachmentId: string,
    input: CreateVisitInput,
  ): Promise<SupervisionVisitView> {
    const profileId = this.universitySupervisorProfileId(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachmentForShare(tx, attachmentId);
      this.requireAssignedAttachment(attachment, profileId);
      if (!CREATABLE_ATTACHMENT_STATUSES.includes(attachment.status)) {
        throw Errors.conflict(`Cannot create a supervision visit while the attachment is ${attachment.status}.`);
      }

      const visit = await repo.createVisit(tx, {
        ...input,
        attachmentId,
        universitySupervisorId: actor.userId,
      });
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "SUPERVISION_VISIT_CREATED",
        targetType: "SupervisionVisit",
        targetId: visit.id,
        metadata: { attachmentId },
      });
      const studentUserId = await notifications.studentUserId(tx, attachment.studentId);
      await notifications.emit(tx, "SUPERVISION_VISIT_CREATED", {
        recipientUserIds: studentUserId ? [studentUserId] : [],
        actorUserId: actor.userId,
        entityId: visit.id,
      });
      return toSupervisionVisitView(visit);
    });
  }

  async listForSupervisor(actor: ActorContext, attachmentId: string): Promise<SupervisionVisitView[]> {
    const profileId = this.universitySupervisorProfileId(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      this.requireAssignedAttachment(await repo.lockAttachmentForShare(tx, attachmentId), profileId);
      return (await repo.listVisits(tx, attachmentId)).map(toSupervisionVisitView);
    });
  }

  async listForStudent(actor: ActorContext, attachmentId: string): Promise<SupervisionVisitView[]> {
    const studentId = this.studentProfileId(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachmentForShare(tx, attachmentId);
      if (!attachment || attachment.studentId !== studentId) throw Errors.notFound(ATTACHMENT_NOT_FOUND);
      return (await repo.listVisits(tx, attachmentId)).map(toSupervisionVisitView);
    });
  }

  async acknowledge(
    actor: ActorContext,
    visitId: string,
    input: AcknowledgeVisitInput,
  ): Promise<SupervisionVisitView> {
    const studentId = this.studentProfileId(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const visit = await repo.lockVisit(tx, visitId);
      if (!visit || visit.attachment.studentId !== studentId) throw Errors.notFound(VISIT_NOT_FOUND);
      if (visit.studentAcknowledgedAt !== null) throw Errors.conflict("This supervision visit has already been acknowledged.");
      if (!(await repo.acknowledge(tx, { visitId, comment: input.comment ?? null }))) throw Errors.conflict(CHANGED);

      const updated = await repo.lockVisit(tx, visitId);
      if (!updated) throw Errors.notFound(VISIT_NOT_FOUND);
      const { attachment: _attachment, ...record } = updated;
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "SUPERVISION_VISIT_ACKNOWLEDGED",
        targetType: "SupervisionVisit",
        targetId: visitId,
        metadata: { attachmentId: visit.attachmentId },
      });
      await notifications.emit(tx, "SUPERVISION_VISIT_ACKNOWLEDGED", {
        recipientUserIds: [visit.universitySupervisorId],
        actorUserId: actor.userId,
        entityId: visitId,
      });
      return toSupervisionVisitView(record);
    });
  }

  private requireAssignedAttachment(
    attachment: AttachmentForVisit | null,
    supervisorProfileId: string,
  ): asserts attachment is AttachmentForVisit {
    if (!attachment || attachment.universitySupervisorId !== supervisorProfileId) {
      throw Errors.notFound(ATTACHMENT_NOT_FOUND);
    }
  }

  private universitySupervisorProfileId(actor: ActorContext): string {
    const profileId = actor.profileIds.universitySupervisor;
    if (!hasRole(actor, "UNIVERSITY_SUPERVISOR") || !profileId) throw Errors.notFound(ATTACHMENT_NOT_FOUND);
    return profileId;
  }

  private studentProfileId(actor: ActorContext): string {
    const profileId = actor.profileIds.student;
    if (!hasRole(actor, "STUDENT") || !profileId) throw Errors.notFound(VISIT_NOT_FOUND);
    return profileId;
  }
}
