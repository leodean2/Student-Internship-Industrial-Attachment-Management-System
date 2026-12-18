import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import { dbClockNow } from "../../infrastructure/db-clock";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import {
  allPeriodWindows,
  hasStarted,
  isLate,
  isMissing,
  periodWindow,
  utcDay,
  type PeriodWindow,
} from "./weekly-log.periods";
import type { WeeklyLogRecord } from "./weekly-log.repository";
import type { PeriodOverview, PeriodState, PeriodsOverview } from "./weekly-log.service";
import {
  REVIEWABLE_ATTACHMENT_STATUSES,
  type AttachmentForReview,
  type AwaitingReviewRecord,
  type WeeklyLogReviewRepository,
} from "./weekly-log-review.repository";
import type { AwaitingReviewQuery, ReviewInput } from "./weekly-log-review.validation";
import type { NotificationEmitter } from "../notification/notification.service";

export interface WeeklyLogReviewServiceDeps {
  repo: WeeklyLogReviewRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  now?: (tx: Tx) => Promise<Date>;
  notifications: NotificationEmitter;
}

export function toReviewLogView(log: WeeklyLogRecord, window: PeriodWindow, attachment: AttachmentForReview) {
  const first = log.versions[0]!;
  const latest = log.versions[log.versions.length - 1]!;
  return {
    attachmentId: log.attachmentId,
    periodNumber: log.periodNumber,
    status: log.status,
    activities: latest.activities,
    skillsLearned: latest.skillsLearned,
    challenges: latest.challenges,
    reflection: latest.reflection,
    revisionComment: log.revisionComment,
    orgVerifiedAt: log.orgVerifiedAt,
    period: { startDate: window.startDate, endDate: window.endDate, deadline: window.deadline },
    versionCount: log.versions.length,
    firstSubmittedAt: first.savedAt,
    lastSubmittedAt: latest.savedAt,
    late: isLate(window, first.savedAt),
    student: {
      name: attachment.student.user.name,
      registrationNumber: attachment.student.registrationNumber,
      course: attachment.student.course,
      yearOfStudy: attachment.student.yearOfStudy,
    },
    organizationName: attachment.organization.name,
  };
}
export type ReviewLogView = ReturnType<typeof toReviewLogView>;

export function toReviewLogDetailView(log: WeeklyLogRecord, window: PeriodWindow, attachment: AttachmentForReview) {
  return {
    ...toReviewLogView(log, window, attachment),
    versions: log.versions.map((version) => ({
      versionNumber: version.versionNumber,
      savedAt: version.savedAt,
      activities: version.activities,
      skillsLearned: version.skillsLearned,
      challenges: version.challenges,
      reflection: version.reflection,
    })),
  };
}
export type ReviewLogDetailView = ReturnType<typeof toReviewLogDetailView>;

export function toAwaitingItem(record: AwaitingReviewRecord, deadlineOffsetDays: number) {
  const window = periodWindow(record.attachment, record.periodNumber, deadlineOffsetDays);
  const first = record.versions[0]?.savedAt ?? null;
  const last = record.versions.length > 0 ? record.versions[record.versions.length - 1]!.savedAt : null;
  return {
    logId: record.id,
    queuedAt: record.updatedAt,
    attachmentId: record.attachmentId,
    periodNumber: record.periodNumber,
    status: record.status,
    versionCount: record.versions.length,
    firstSubmittedAt: first,
    lastSubmittedAt: last,
    late: window ? isLate(window, first) : false,
    period: window ? { startDate: window.startDate, endDate: window.endDate, deadline: window.deadline } : null,
    student: {
      name: record.attachment.student.user.name,
      registrationNumber: record.attachment.student.registrationNumber,
      course: record.attachment.student.course,
      yearOfStudy: record.attachment.student.yearOfStudy,
    },
    organizationName: record.attachment.organization.name,
  };
}
export type AwaitingReviewItem = ReturnType<typeof toAwaitingItem>;

const ATTACHMENT_NOT_FOUND = "Attachment not found.";
const PERIOD_NOT_FOUND = "Period not found.";
const LOG_NOT_FOUND = "Weekly log not found.";
const CHANGED = "This log was changed by someone else. Reload and try again.";

export class WeeklyLogReviewService {
  private readonly now: (tx: Tx) => Promise<Date>;

  constructor(private readonly deps: WeeklyLogReviewServiceDeps) {
    this.now = deps.now ?? dbClockNow;
  }

  async awaitingReview(actor: ActorContext, query: AwaitingReviewQuery): Promise<AwaitingReviewItem[]> {
    const profileId = this.profileIdOf(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      const offset = await this.scheduleOffset(tx);
      const rows = await repo.listAwaitingReview(tx, profileId, query);
      return rows.map((row) => toAwaitingItem(row, offset));
    });
  }

  async periods(actor: ActorContext, attachmentId: string): Promise<PeriodsOverview> {
    const profileId = this.profileIdOf(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await this.assignedAttachment(tx, profileId, attachmentId, false);
      const offset = await this.scheduleOffset(tx);
      const today = utcDay(await this.now(tx));
      const submitted = new Map(
        (await repo.listLogs(tx, attachmentId))
          .filter((log) => log.versions.length > 0)
          .map((log) => [log.periodNumber, log]),
      );

      const periods = allPeriodWindows(attachment, offset).map((window): PeriodOverview => {
        const log = submitted.get(window.periodNumber);
        const state: PeriodState = log ? log.status : hasStarted(window, today) ? "NOT_WRITTEN" : "NOT_STARTED";
        return {
          periodNumber: window.periodNumber,
          startDate: window.startDate,
          endDate: window.endDate,
          deadline: window.deadline,
          state,
          missing: isMissing(window, today, log !== undefined),
          late: isLate(window, log?.versions[0]?.savedAt ?? null),
          verified: log?.orgVerifiedAt != null,
          versionCount: log?.versions.length ?? 0,
        };
      });
      return {
        attachmentId,
        reportingPeriodLengthDays: attachment.reportingPeriodLengthDays,
        submissionDeadlineOffsetDays: offset,
        periods,
      };
    });
  }

  async getLog(actor: ActorContext, attachmentId: string, periodNumber: number): Promise<ReviewLogDetailView> {
    const profileId = this.profileIdOf(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await this.assignedAttachment(tx, profileId, attachmentId, false);
      const window = periodWindow(attachment, periodNumber, await this.scheduleOffset(tx));
      if (!window) throw Errors.notFound(PERIOD_NOT_FOUND);
      const log = await repo.findLog(tx, attachmentId, periodNumber);
      if (!log || log.versions.length === 0) throw Errors.notFound(LOG_NOT_FOUND);
      return toReviewLogDetailView(log, window, attachment);
    });
  }

  async review(
    actor: ActorContext,
    attachmentId: string,
    periodNumber: number,
    input: ReviewInput,
  ): Promise<ReviewLogView> {
    const profileId = this.profileIdOf(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await this.assignedAttachment(tx, profileId, attachmentId, true);
      if (!REVIEWABLE_ATTACHMENT_STATUSES.includes(attachment.status)) {
        throw Errors.conflict(`Cannot review logs while the attachment is ${attachment.status}.`);
      }
      const window = periodWindow(attachment, periodNumber, await this.scheduleOffset(tx));
      if (!window) throw Errors.notFound(PERIOD_NOT_FOUND);

      const log = await repo.lockLog(tx, attachmentId, periodNumber);
      if (!log || log.versions.length === 0) throw Errors.notFound(LOG_NOT_FOUND);
      if (log.status !== "SUBMITTED") throw Errors.conflict(`Cannot review a log that is ${log.status}.`);

      const versionNumber = log.versions[log.versions.length - 1]!.versionNumber;
      const moved =
        input.decision === "REVIEWED"
          ? await repo.markReviewed(tx, { id: log.id, reviewerUserId: actor.userId })
          : await repo.markNeedsRevision(tx, { id: log.id, reviewerUserId: actor.userId, comment: input.comment });
      if (!moved) throw Errors.conflict(CHANGED);

      await audit.record(tx, {
        actorUserId: actor.userId,
        action: input.decision === "REVIEWED" ? "WEEKLY_LOG_REVIEWED" : "WEEKLY_LOG_REVISION_REQUESTED",
        targetType: "WeeklyLog",
        targetId: log.id,
        metadata: {
          attachmentId,
          periodNumber,
          versionNumber,
          fromStatus: "SUBMITTED",
          toStatus: input.decision,
        },
      });
      const parties = await notifications.attachmentParties(tx, attachmentId);
      await notifications.emit(
        tx,
        input.decision === "REVIEWED" ? "WEEKLY_LOG_REVIEWED" : "WEEKLY_LOG_REVISION_REQUESTED",
        {
          recipientUserIds: parties ? [parties.studentUserId] : [],
          actorUserId: actor.userId,
          entityId: log.id,
        },
      );

      const fresh = await repo.findLog(tx, attachmentId, periodNumber);
      if (!fresh) throw Errors.notFound(LOG_NOT_FOUND);
      return toReviewLogView(fresh, window, attachment);
    });
  }

  private async assignedAttachment(
    tx: Tx,
    profileId: string,
    attachmentId: string,
    lock: boolean,
  ): Promise<AttachmentForReview> {
    const attachment = lock
      ? await this.deps.repo.lockAttachmentForReviewShare(tx, attachmentId)
      : await this.deps.repo.findAttachmentForReview(tx, attachmentId);
    if (!attachment || attachment.universitySupervisorId !== profileId) throw Errors.notFound(ATTACHMENT_NOT_FOUND);
    return attachment;
  }

  private async scheduleOffset(tx: Tx): Promise<number> {
    const offset = await this.deps.repo.getDeadlineOffsetDays(tx);
    if (offset === null) throw new Error("The reporting schedule is not configured.");
    return offset;
  }

  private profileIdOf(actor: ActorContext): string {
    const profileId = actor.profileIds.universitySupervisor;
    if (!hasRole(actor, "UNIVERSITY_SUPERVISOR") || !profileId) throw Errors.forbidden();
    return profileId;
  }
}
