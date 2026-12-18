import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import { periodWindow, type PeriodWindow } from "./weekly-log.periods";
import type { WeeklyLogRecord } from "./weekly-log.repository";
import { REVIEWABLE_ATTACHMENT_STATUSES } from "./weekly-log-review.repository";
import type { AttachmentForOrg, WeeklyLogOrgRepository } from "./weekly-log-org.repository";
import type { NotificationEmitter } from "../notification/notification.service";

export interface WeeklyLogOrgServiceDeps {
  repo: WeeklyLogOrgRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  notifications: NotificationEmitter;
}

export function toOrgLogView(log: WeeklyLogRecord, window: PeriodWindow, attachment: AttachmentForOrg) {
  const latest = log.versions[log.versions.length - 1]!;
  return {
    attachmentId: log.attachmentId,
    periodNumber: log.periodNumber,
    status: log.status,
    versionNumber: latest.versionNumber,
    activities: latest.activities,
    skillsLearned: latest.skillsLearned,
    challenges: latest.challenges,
    reflection: latest.reflection,
    orgVerifiedAt: log.orgVerifiedAt,
    period: { startDate: window.startDate, endDate: window.endDate },
    studentName: attachment.student.user.name,
  };
}
export type OrgLogView = ReturnType<typeof toOrgLogView>;

const ATTACHMENT_NOT_FOUND = "Attachment not found.";
const LOG_NOT_FOUND = "Weekly log not found.";

export class WeeklyLogOrgService {
  constructor(private readonly deps: WeeklyLogOrgServiceDeps) {}

  async list(actor: ActorContext, attachmentId: string): Promise<OrgLogView[]> {
    const profileIds = this.profileIdsOf(actor);
    return this.deps.runTx(async (tx) => {
      const attachment = await this.assigned(tx, profileIds, attachmentId, false);
      const offset = await this.offset(tx);
      const logs = await this.deps.repo.listLogs(tx, attachmentId);
      return logs.flatMap((log) => {
        const window = periodWindow(attachment, log.periodNumber, offset);
        return window && log.versions.length > 0 ? [toOrgLogView(log, window, attachment)] : [];
      });
    });
  }

  async get(actor: ActorContext, attachmentId: string, periodNumber: number): Promise<OrgLogView> {
    const profileIds = this.profileIdsOf(actor);
    return this.deps.runTx(async (tx) => {
      const attachment = await this.assigned(tx, profileIds, attachmentId, false);
      const window = periodWindow(attachment, periodNumber, await this.offset(tx));
      const log = await this.deps.repo.findLog(tx, attachmentId, periodNumber);
      if (!window || !log || log.versions.length === 0) throw Errors.notFound(LOG_NOT_FOUND);
      return toOrgLogView(log, window, attachment);
    });
  }

  async verify(
    actor: ActorContext,
    attachmentId: string,
    periodNumber: number,
    versionNumber: number,
  ): Promise<OrgLogView> {
    const profileIds = this.profileIdsOf(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await this.assigned(tx, profileIds, attachmentId, true);
      if (!REVIEWABLE_ATTACHMENT_STATUSES.includes(attachment.status)) {
        throw Errors.conflict(`Cannot verify logs while the attachment is ${attachment.status}.`);
      }
      const window = periodWindow(attachment, periodNumber, await this.offset(tx));
      const log = await repo.lockLog(tx, attachmentId, periodNumber);
      if (!window || !log || log.versions.length === 0) throw Errors.notFound(LOG_NOT_FOUND);
      if (log.status !== "SUBMITTED" && log.status !== "REVIEWED") {
        throw Errors.conflict(`Cannot verify a log that is ${log.status}.`);
      }
      if (log.versions[log.versions.length - 1]!.versionNumber !== versionNumber) {
        throw Errors.conflict("This log has a newer version. Reload and try again.");
      }
      if (log.orgVerifiedAt) throw Errors.conflict("This log is already verified.");
      if (!(await repo.markVerified(tx, { id: log.id, verifierUserId: actor.userId }))) {
        throw Errors.conflict("This log was changed by someone else. Reload and try again.");
      }
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "WEEKLY_LOG_ORG_VERIFIED",
        targetType: "WeeklyLog",
        targetId: log.id,
        metadata: { attachmentId, periodNumber, versionNumber },
      });
      const parties = await notifications.attachmentParties(tx, attachmentId);
      await notifications.emit(tx, "WEEKLY_LOG_ORG_VERIFIED", {
        recipientUserIds: parties ? [parties.studentUserId] : [],
        actorUserId: actor.userId,
        entityId: log.id,
      });
      const fresh = await repo.findLog(tx, attachmentId, periodNumber);
      if (!fresh) throw Errors.notFound(LOG_NOT_FOUND);
      return toOrgLogView(fresh, window, attachment);
    });
  }

  private async assigned(
    tx: Tx,
    profileIds: string[],
    id: string,
    lock: boolean,
  ) {
    const attachment = lock
      ? await this.deps.repo.lockAttachmentForOrgShare(tx, id)
      : await this.deps.repo.findAttachmentForOrg(tx, id);
    if (!attachment || !profileIds.includes(attachment.organizationSupervisorId)) {
      throw Errors.notFound(ATTACHMENT_NOT_FOUND);
    }
    return attachment;
  }

  private async offset(tx: Tx): Promise<number> {
    const offset = await this.deps.repo.getDeadlineOffsetDays(tx);
    if (offset === null) throw new Error("The reporting schedule is not configured.");
    return offset;
  }

  private profileIdsOf(actor: ActorContext): string[] {
    const ids = (actor.profileIds.organizationSupervisor ?? []).map((profile) => profile.profileId);
    if (!hasRole(actor, "ORGANIZATION_SUPERVISOR") || ids.length === 0) throw Errors.forbidden();
    return ids;
  }
}
