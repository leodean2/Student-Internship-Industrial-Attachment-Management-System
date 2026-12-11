import type { ApplicationStatus } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { isUniqueViolation } from "../../shared/db/errors";
import { Errors } from "../../shared/errors";
import { canAcceptApplications } from "../organization/organization-eligibility";
import { isProfileComplete } from "../student-profile/student-profile.completeness";
import type { ReapplicationClearanceGate } from "../attachment-termination/termination.clearance";
import {
  STUDENT_CANCELLABLE_STATUSES,
  type ApplicationListQuery,
  type ApplicationRecord,
  type ApplicationRepository,
} from "./application.repository";
import type { CancelInput, CreateInput, UpdateDraftInput } from "./application.validation";

export interface ApplicationServiceDeps {
  repo: ApplicationRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  clearance: ReapplicationClearanceGate;
}

/** What a student sees of their own application: no reviewer or supervisor identities. */
export interface ApplicationView {
  id: string;
  status: ApplicationStatus;
  organization: { id: string; name: string };
  createdBy: "STUDENT" | "ADMIN";
  attachmentId: string | null;
  studentAcknowledgedAt: Date | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  declineReason: string | null;
  declinedAt: Date | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toApplicationView(record: ApplicationRecord, viewerUserId: string): ApplicationView {
  return {
    id: record.id,
    status: record.status,
    organization: { id: record.organization.id, name: record.organization.name },
    createdBy: record.createdById === viewerUserId ? "STUDENT" : "ADMIN",
    attachmentId: record.attachment?.id ?? null,
    studentAcknowledgedAt: record.studentAcknowledgedAt,
    reviewedAt: record.reviewedAt,
    rejectionReason: record.rejectionReason,
    declineReason: record.declineReason,
    declinedAt: record.declinedAt,
    cancelledAt: record.cancelledAt,
    cancellationReason: record.cancellationReason,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

const NOT_FOUND = "Application not found.";
const CHANGED = "This application was changed by someone else. Reload and try again.";
const IN_PROGRESS = "You already have an application in progress.";
const ATTACHMENT_IN_PROGRESS = "You already have an attachment in progress.";
const CLEARANCE_REQUIRED = "An administrator must clear you before you can apply again.";
// Deliberately generic: a student is not told why an organization is unavailable (no status disclosure).
const NOT_ACCEPTING = "This organization is not accepting applications.";
const PROFILE_INCOMPLETE = "Complete your profile before submitting an application.";

export class ApplicationService {
  constructor(private readonly deps: ApplicationServiceDeps) {}

  async create(actor: ActorContext, input: CreateInput): Promise<ApplicationView> {
    const studentId = this.studentIdOf(actor);
    const { repo, audit, runTx } = this.deps;
    try {
      return await runTx(async (tx) => {
        await this.requireAcceptingOrganization(tx, input.organizationId);
        if (await repo.findUnresolvedIdForStudent(tx, studentId)) throw Errors.conflict(IN_PROGRESS);
        if (await repo.hasNonTerminalAttachment(tx, studentId)) throw Errors.conflict(ATTACHMENT_IN_PROGRESS);
        if (await this.deps.clearance.hasUnclearedTermination(tx, studentId)) throw Errors.conflict(CLEARANCE_REQUIRED);

        const created = await repo.insertDraft(tx, {
          studentId,
          organizationId: input.organizationId,
          createdById: actor.userId,
        });
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "APPLICATION_CREATED",
          targetType: "AttachmentApplication",
          targetId: created.id,
          metadata: { toStatus: "DRAFT", organizationId: input.organizationId },
        });
        return toApplicationView(created, actor.userId);
      });
    } catch (error) {
      // The partial unique index is the real guard; this covers two concurrent creates.
      if (isUniqueViolation(error)) throw Errors.conflict(IN_PROGRESS);
      throw error;
    }
  }

  async updateDraft(actor: ActorContext, id: string, input: UpdateDraftInput): Promise<ApplicationView> {
    const studentId = this.studentIdOf(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const row = await this.loadOwnedLocked(tx, studentId, id);
      if (row.status !== "DRAFT") throw Errors.conflict("Only a draft application can be edited.");
      if (row.organizationId === input.organizationId) return toApplicationView(row, actor.userId);

      await this.requireAcceptingOrganization(tx, input.organizationId);
      if (!(await repo.updateDraftOrganization(tx, id, input.organizationId))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_UPDATED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromOrganizationId: row.organizationId, toOrganizationId: input.organizationId },
      });
      return toApplicationView(await this.reload(tx, studentId, id), actor.userId);
    });
  }

  submit(actor: ActorContext, id: string): Promise<ApplicationView> {
    return this.enterReview(actor, id, "submit");
  }

  /** The student's side of an Admin-created application (D34): acknowledgement is the submit step. */
  acknowledge(actor: ActorContext, id: string): Promise<ApplicationView> {
    return this.enterReview(actor, id, "acknowledge");
  }

  async cancel(actor: ActorContext, id: string, input: CancelInput): Promise<ApplicationView> {
    const studentId = this.studentIdOf(actor);
    const { repo, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const row = await this.loadOwnedLocked(tx, studentId, id);
      if (!(STUDENT_CANCELLABLE_STATUSES as readonly ApplicationStatus[]).includes(row.status)) {
        throw Errors.conflict(`Cannot cancel an application that is ${row.status}.`);
      }
      const cancelled = await repo.cancel(tx, {
        id,
        cancelledById: actor.userId,
        reason: input.reason ?? null,
      });
      if (!cancelled) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_CANCELLED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromStatus: row.status, toStatus: "CANCELLED" },
      });
      return toApplicationView(await this.reload(tx, studentId, id), actor.userId);
    });
  }

  async listMine(actor: ActorContext, query: ApplicationListQuery): Promise<ApplicationView[]> {
    const studentId = this.studentIdOf(actor);
    return this.deps.runTx(async (tx) => {
      const rows = await this.deps.repo.listOwned(tx, studentId, query);
      return rows.map((row) => toApplicationView(row, actor.userId));
    });
  }

  async getMine(actor: ActorContext, id: string): Promise<ApplicationView> {
    const studentId = this.studentIdOf(actor);
    return this.deps.runTx(async (tx) => toApplicationView(await this.reload(tx, studentId, id), actor.userId));
  }

  /**
   * DRAFT or ADMIN_CREATED to UNDER_REVIEW. Lock order: application row, then organization row (FOR SHARE).
   * Both routes require an accepting organization and a complete profile (O-6, O-7).
   */
  private async enterReview(actor: ActorContext, id: string, mode: "submit" | "acknowledge"): Promise<ApplicationView> {
    const studentId = this.studentIdOf(actor);
    const { repo, audit, runTx } = this.deps;
    const from: ApplicationStatus = mode === "submit" ? "DRAFT" : "ADMIN_CREATED";
    return runTx(async (tx) => {
      const row = await this.loadOwnedLocked(tx, studentId, id);
      if (row.status !== from) throw Errors.conflict(`Cannot ${mode} an application that is ${row.status}.`);

      const organization = await repo.lockOrganizationForShare(tx, row.organizationId);
      if (!organization || !canAcceptApplications(organization)) throw Errors.conflict(NOT_ACCEPTING);

      const profile = await repo.getProfileFields(tx, studentId);
      if (!profile || !isProfileComplete(profile)) throw Errors.conflict(PROFILE_INCOMPLETE);

      const moved = mode === "submit" ? await repo.submitDraft(tx, id) : await repo.acknowledge(tx, id);
      if (!moved) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: mode === "submit" ? "APPLICATION_SUBMITTED" : "APPLICATION_ACKNOWLEDGED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromStatus: from, toStatus: "UNDER_REVIEW", organizationId: row.organizationId },
      });
      return toApplicationView(await this.reload(tx, studentId, id), actor.userId);
    });
  }

  /** Another student's application and a missing one are indistinguishable: both 404. */
  private async loadOwnedLocked(tx: Tx, studentId: string, id: string): Promise<ApplicationRecord> {
    const row = await this.deps.repo.lockById(tx, id);
    if (!row || row.studentId !== studentId) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private async reload(tx: Tx, studentId: string, id: string): Promise<ApplicationRecord> {
    const row = await this.deps.repo.findOwned(tx, studentId, id);
    if (!row) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private async requireAcceptingOrganization(tx: Tx, organizationId: string): Promise<void> {
    const organization = await this.deps.repo.lockOrganizationForShare(tx, organizationId);
    if (!organization || !canAcceptApplications(organization)) {
      throw Errors.validation([{ path: "organizationId", message: NOT_ACCEPTING }]);
    }
  }

  private studentIdOf(actor: ActorContext): string {
    const studentId = actor.profileIds.student;
    if (!hasRole(actor, "STUDENT") || !studentId) throw Errors.forbidden();
    return studentId;
  }
}
