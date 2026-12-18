import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import { dbClockNow } from "../../infrastructure/db-clock";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { isUniqueViolation } from "../../shared/db/errors";
import { Errors } from "../../shared/errors";
import { canAcceptApplications } from "../organization/organization-eligibility";
import { attachmentDateIssues } from "./application-org.dates";
import type {
  ApplicationOrgRepository,
  OrgApplicationListQuery,
  OrgApplicationRecord,
  SupervisorScope,
} from "./application-org.repository";
import type { AcceptInput, DeclineInput } from "./application-org.validation";
import type { NotificationEmitter } from "../notification/notification.service";

export interface ApplicationOrgServiceDeps {
  repo: ApplicationOrgRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  now?: (tx: Tx) => Promise<Date>;
  notifications: NotificationEmitter;
}

export function toOrgApplicationView(record: OrgApplicationRecord, profileIds: readonly string[]) {
  return {
    id: record.id,
    status: record.status,
    claimedByMe: record.claimedBySupervisorId !== null && profileIds.includes(record.claimedBySupervisorId),
    organization: { id: record.organization.id, name: record.organization.name },
    student: {
      name: record.student.user.name,
      university: record.student.university,
      course: record.student.course,
      yearOfStudy: record.student.yearOfStudy,
    },
    claimedAt: record.claimedAt,
    declinedAt: record.declinedAt,
    declineReason: record.declineReason,
    attachmentId: record.attachment?.id ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
export type OrgApplicationView = ReturnType<typeof toOrgApplicationView>;

interface SupervisorProfile {
  profileId: string;
  organizationId: string;
}
interface Scope extends SupervisorScope {
  profiles: SupervisorProfile[];
}

const NOT_FOUND = "Application not found.";
const CHANGED = "This application was changed by someone else. Reload and try again.";
const NOT_ACCEPTING = "This organization is not accepting applications.";
const ATTACHMENT_IN_PROGRESS = "This student already has an attachment in progress.";

export class ApplicationOrgService {
  private readonly now: (tx: Tx) => Promise<Date>;

  constructor(private readonly deps: ApplicationOrgServiceDeps) {
    this.now = deps.now ?? dbClockNow;
  }

  async list(actor: ActorContext, query: OrgApplicationListQuery): Promise<OrgApplicationView[]> {
    const scope = this.scopeOf(actor);
    return this.deps.runTx(async (tx) => {
      const rows = await this.deps.repo.listVisible(tx, scope, query);
      return rows.map((row) => toOrgApplicationView(row, scope.profileIds));
    });
  }

  async get(actor: ActorContext, id: string): Promise<OrgApplicationView> {
    const scope = this.scopeOf(actor);
    return this.deps.runTx(async (tx) => {
      const row = await this.deps.repo.findVisible(tx, scope, id);
      if (!row) throw Errors.notFound(NOT_FOUND);
      return toOrgApplicationView(row, scope.profileIds);
    });
  }

  async claim(actor: ActorContext, id: string): Promise<OrgApplicationView> {
    const scope = this.scopeOf(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const { row, profile } = await this.lockVisible(tx, scope, id);
      if (row.status !== "APPROVED") throw Errors.conflict(`Cannot claim an application that is ${row.status}.`);
      await this.requireAcceptingOrganization(tx, row.organizationId);

      if (!(await repo.claim(tx, { id, profileId: profile.profileId }))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_CLAIMED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromStatus: "APPROVED", toStatus: "CLAIMED", organizationId: row.organizationId },
      });
      const studentUserId = await notifications.studentUserId(tx, row.studentId);
      if (!studentUserId) throw new Error("Student profile is missing its user.");
      await notifications.emit(tx, "APPLICATION_CLAIMED", {
        recipientUserIds: [studentUserId],
        actorUserId: actor.userId,
        entityId: id,
      });
      return toOrgApplicationView(await this.reload(tx, id), scope.profileIds);
    });
  }

  async accept(actor: ActorContext, id: string, input: AcceptInput): Promise<OrgApplicationView> {
    const scope = this.scopeOf(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const { row, profile } = await this.lockVisible(tx, scope, id);
      if (row.status !== "CLAIMED") throw Errors.conflict(`Cannot accept an application that is ${row.status}.`);
      await this.requireAcceptingOrganization(tx, row.organizationId);

      const issues = attachmentDateIssues(input.startDate, input.endDate, await this.now(tx));
      if (issues.length > 0) throw Errors.validation(issues);
      if (await repo.hasNonTerminalAttachment(tx, row.studentId)) throw Errors.conflict(ATTACHMENT_IN_PROGRESS);

      const periodLengthDays = await repo.getReportingPeriodLengthDays(tx);
      if (periodLengthDays === null || periodLengthDays <= 0) {
        throw new Error("The reporting schedule is not configured.");
      }

      // #115: link to the student's most recent ENDED_EARLY attachment that has no successor. The row is locked
      // FOR UPDATE and unique(previousAttachmentId) backstops a concurrent link.
      const previousAttachmentId = await repo.findReplaceableAttachmentForUpdate(tx, row.studentId);

      let attachment: { id: string };
      try {
        attachment = await repo.createAttachment(tx, {
          applicationId: id,
          studentId: row.studentId,
          organizationId: row.organizationId,
          organizationSupervisorId: profile.profileId,
          previousAttachmentId,
          startDate: input.startDate,
          endDate: input.endDate,
          reportingPeriodLengthDays: periodLengthDays,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw Errors.conflict("An attachment already exists for this application or replacement link.");
        }
        throw error;
      }
      if (!(await repo.markAccepted(tx, { id, profileId: profile.profileId }))) throw Errors.conflict(CHANGED);

      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_ACCEPTED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: {
          fromStatus: "CLAIMED",
          toStatus: "ACCEPTED",
          organizationId: row.organizationId,
          attachmentId: attachment.id,
        },
      });
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "ATTACHMENT_CREATED",
        targetType: "Attachment",
        targetId: attachment.id,
        metadata: {
          applicationId: id,
          status: "CONFIRMED",
          organizationId: row.organizationId,
          reportingPeriodLengthDays: periodLengthDays,
          ...(previousAttachmentId === null ? {} : { previousAttachmentId }),
        },
      });
      const parties = await notifications.attachmentParties(tx, attachment.id);
      if (!parties) throw new Error("Created attachment is missing notification parties.");
      await notifications.emit(tx, "APPLICATION_ACCEPTED", {
        recipientUserIds: [parties.studentUserId],
        actorUserId: actor.userId,
        entityId: attachment.id,
      });
      await notifications.emit(tx, "ATTACHMENT_CONFIRMED", {
        recipientUserIds: [
          parties.studentUserId,
          parties.organizationSupervisorUserId,
          ...(parties.universitySupervisorUserId ? [parties.universitySupervisorUserId] : []),
        ],
        actorUserId: actor.userId,
        entityId: attachment.id,
      });
      return toOrgApplicationView(await this.reload(tx, id), scope.profileIds);
    });
  }

  async decline(actor: ActorContext, id: string, input: DeclineInput): Promise<OrgApplicationView> {
    const scope = this.scopeOf(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const { row, profile } = await this.lockVisible(tx, scope, id);
      if (row.status !== "CLAIMED") throw Errors.conflict(`Cannot decline an application that is ${row.status}.`);

      if (!(await repo.decline(tx, { id, profileId: profile.profileId, reason: input.reason }))) {
        throw Errors.conflict(CHANGED);
      }
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "APPLICATION_DECLINED",
        targetType: "AttachmentApplication",
        targetId: id,
        metadata: { fromStatus: "CLAIMED", toStatus: "DECLINED", organizationId: row.organizationId },
      });
      const studentUserId = await notifications.studentUserId(tx, row.studentId);
      if (!studentUserId) throw new Error("Student profile is missing its user.");
      await notifications.emit(tx, "APPLICATION_DECLINED", {
        recipientUserIds: [studentUserId],
        actorUserId: actor.userId,
        entityId: id,
      });
      return toOrgApplicationView(await this.reload(tx, id), scope.profileIds);
    });
  }

  private async lockVisible(
    tx: Tx,
    scope: Scope,
    id: string,
  ): Promise<{ row: OrgApplicationRecord; profile: SupervisorProfile }> {
    const row = await this.deps.repo.lockById(tx, id);
    const profile = row ? scope.profiles.find((candidate) => candidate.organizationId === row.organizationId) : undefined;
    if (!row || !profile) throw Errors.notFound(NOT_FOUND);
    if (row.status !== "APPROVED" && row.claimedBySupervisorId !== profile.profileId) throw Errors.notFound(NOT_FOUND);
    return { row, profile };
  }

  private async reload(tx: Tx, id: string): Promise<OrgApplicationRecord> {
    const row = await this.deps.repo.findById(tx, id);
    if (!row) throw Errors.notFound(NOT_FOUND);
    return row;
  }

  private async requireAcceptingOrganization(tx: Tx, organizationId: string): Promise<void> {
    const organization = await this.deps.repo.lockOrganizationForShare(tx, organizationId);
    if (!organization || !canAcceptApplications(organization)) throw Errors.conflict(NOT_ACCEPTING);
  }

  private scopeOf(actor: ActorContext): Scope {
    const profiles = [...(actor.profileIds.organizationSupervisor ?? [])];
    if (!hasRole(actor, "ORGANIZATION_SUPERVISOR") || profiles.length === 0) throw Errors.forbidden();
    return {
      profiles,
      organizationIds: [...new Set(profiles.map((profile) => profile.organizationId))],
      profileIds: profiles.map((profile) => profile.profileId),
    };
  }
}
