import type { AttachmentStatus, WeeklyLogStatus } from "@prisma/client";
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
import type { AttachmentForLogs, LogContent, WeeklyLogRecord, WeeklyLogRepository } from "./weekly-log.repository";
import { ACTIVITIES_MIN_TO_SUBMIT, type LogContentInput } from "./weekly-log.validation";
import type { NotificationEmitter } from "../notification/notification.service";

export interface WeeklyLogServiceDeps {
  repo: WeeklyLogRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  now?: (tx: Tx) => Promise<Date>;
  notifications: NotificationEmitter;
}

const WRITABLE_ATTACHMENT_STATUSES: readonly AttachmentStatus[] = ["ACTIVE", "COMPLETION_PENDING"];
const EDITABLE_LOG_STATUSES: readonly WeeklyLogStatus[] = ["DRAFT", "NEEDS_REVISION"];

export function toWeeklyLogView(log: WeeklyLogRecord, window: PeriodWindow) {
  const firstSubmittedAt = log.versions[0]?.savedAt ?? null;
  const lastSubmittedAt = log.versions.length > 0 ? log.versions[log.versions.length - 1]!.savedAt : null;
  return {
    attachmentId: log.attachmentId,
    periodNumber: log.periodNumber,
    status: log.status,
    activities: log.activities,
    skillsLearned: log.skillsLearned,
    challenges: log.challenges,
    reflection: log.reflection,
    revisionComment: log.revisionComment,
    orgVerifiedAt: log.orgVerifiedAt,
    period: { startDate: window.startDate, endDate: window.endDate, deadline: window.deadline },
    versionCount: log.versions.length,
    firstSubmittedAt,
    lastSubmittedAt,
    late: isLate(window, firstSubmittedAt),
    createdAt: log.createdAt,
    updatedAt: log.updatedAt,
  };
}
export type WeeklyLogView = ReturnType<typeof toWeeklyLogView>;

export function toWeeklyLogDetailView(log: WeeklyLogRecord, window: PeriodWindow) {
  return {
    ...toWeeklyLogView(log, window),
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
export type WeeklyLogDetailView = ReturnType<typeof toWeeklyLogDetailView>;

export type PeriodState = "NOT_STARTED" | "NOT_WRITTEN" | WeeklyLogStatus;

export interface PeriodOverview {
  periodNumber: number;
  startDate: Date;
  endDate: Date;
  deadline: Date;
  state: PeriodState;
  missing: boolean;
  late: boolean;
  verified: boolean;
  versionCount: number;
}

export interface PeriodsOverview {
  attachmentId: string;
  reportingPeriodLengthDays: number;
  submissionDeadlineOffsetDays: number;
  periods: PeriodOverview[];
}

const ATTACHMENT_NOT_FOUND = "Attachment not found.";
const PERIOD_NOT_FOUND = "Period not found.";
const LOG_NOT_FOUND = "Weekly log not found.";
const CHANGED = "This log was changed by someone else. Reload and try again.";

const sameContent = (log: LogContent, content: LogContent): boolean =>
  log.activities === content.activities &&
  log.skillsLearned === content.skillsLearned &&
  log.challenges === content.challenges &&
  log.reflection === content.reflection;

export class WeeklyLogService {
  private readonly now: (tx: Tx) => Promise<Date>;

  constructor(private readonly deps: WeeklyLogServiceDeps) {
    this.now = deps.now ?? dbClockNow;
  }

  async periods(actor: ActorContext, attachmentId: string): Promise<PeriodsOverview> {
    const studentId = this.studentIdOf(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.findAttachment(tx, attachmentId);
      if (!attachment || attachment.studentId !== studentId) throw Errors.notFound(ATTACHMENT_NOT_FOUND);
      const offset = await this.scheduleOffset(tx);
      const today = utcDay(await this.now(tx));
      const byPeriod = new Map((await repo.listLogs(tx, attachmentId)).map((log) => [log.periodNumber, log]));

      const periods = allPeriodWindows(attachment, offset).map((window): PeriodOverview => {
        const log = byPeriod.get(window.periodNumber);
        const versionCount = log?.versions.length ?? 0;
        const state: PeriodState = log ? log.status : hasStarted(window, today) ? "NOT_WRITTEN" : "NOT_STARTED";
        return {
          periodNumber: window.periodNumber,
          startDate: window.startDate,
          endDate: window.endDate,
          deadline: window.deadline,
          state,
          missing: isMissing(window, today, versionCount > 0),
          late: isLate(window, log?.versions[0]?.savedAt ?? null),
          verified: log?.orgVerifiedAt != null,
          versionCount,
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

  async getLog(actor: ActorContext, attachmentId: string, periodNumber: number): Promise<WeeklyLogDetailView> {
    const studentId = this.studentIdOf(actor);
    const { repo, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.findAttachment(tx, attachmentId);
      if (!attachment || attachment.studentId !== studentId) throw Errors.notFound(ATTACHMENT_NOT_FOUND);
      const window = periodWindow(attachment, periodNumber, await this.scheduleOffset(tx));
      if (!window) throw Errors.notFound(PERIOD_NOT_FOUND);
      const log = await repo.findLog(tx, attachmentId, periodNumber);
      if (!log) throw Errors.notFound(LOG_NOT_FOUND);
      return toWeeklyLogDetailView(log, window);
    });
  }

  async saveDraft(
    actor: ActorContext,
    attachmentId: string,
    periodNumber: number,
    content: LogContentInput,
  ): Promise<WeeklyLogView> {
    const studentId = this.studentIdOf(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await this.lockOwnedAttachment(tx, studentId, attachmentId);
      this.requireWritable(attachment);
      const window = await this.openWindow(tx, attachment, periodNumber);

      const created = await repo.ensureDraft(tx, { attachmentId, periodNumber, content });
      const log = await repo.lockLog(tx, attachmentId, periodNumber);
      if (!log) throw new Error("A weekly log disappeared right after it was created.");

      if (created) {
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "WEEKLY_LOG_CREATED",
          targetType: "WeeklyLog",
          targetId: log.id,
          metadata: { attachmentId, periodNumber },
        });
        return toWeeklyLogView(log, window);
      }

      if (!EDITABLE_LOG_STATUSES.includes(log.status)) throw Errors.conflict(`Cannot edit a log that is ${log.status}.`);
      if (sameContent(log, content)) return toWeeklyLogView(log, window);
      if (!(await repo.updateContent(tx, { id: log.id, content }))) throw Errors.conflict(CHANGED);
      return toWeeklyLogView(await this.reload(tx, attachmentId, periodNumber), window);
    });
  }

  async submit(actor: ActorContext, attachmentId: string, periodNumber: number): Promise<WeeklyLogView> {
    const studentId = this.studentIdOf(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await this.lockOwnedAttachment(tx, studentId, attachmentId);
      this.requireWritable(attachment);
      const window = await this.openWindow(tx, attachment, periodNumber);

      const log = await repo.lockLog(tx, attachmentId, periodNumber);
      if (!log) throw Errors.notFound(LOG_NOT_FOUND);
      if (!EDITABLE_LOG_STATUSES.includes(log.status)) throw Errors.conflict(`Cannot submit a log that is ${log.status}.`);
      if (log.activities.trim().length < ACTIVITIES_MIN_TO_SUBMIT) {
        throw Errors.validation([
          { path: "activities", message: `Activities must be at least ${ACTIVITIES_MIN_TO_SUBMIT} characters to submit.` },
        ]);
      }

      const fromStatus = log.status;
      const versionNumber = await repo.insertVersion(tx, log.id);
      if (!(await repo.markSubmitted(tx, { id: log.id, fromStatus }))) throw Errors.conflict(CHANGED);
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "WEEKLY_LOG_SUBMITTED",
        targetType: "WeeklyLog",
        targetId: log.id,
        metadata: { attachmentId, periodNumber, versionNumber, fromStatus, toStatus: "SUBMITTED" },
      });
      const parties = await notifications.attachmentParties(tx, attachmentId);
      await notifications.emit(tx, "WEEKLY_LOG_SUBMITTED", {
        recipientUserIds: parties?.universitySupervisorUserId ? [parties.universitySupervisorUserId] : [],
        actorUserId: actor.userId,
        entityId: log.id,
      });
      return toWeeklyLogView(await this.reload(tx, attachmentId, periodNumber), window);
    });
  }

  private async lockOwnedAttachment(tx: Tx, studentId: string, attachmentId: string): Promise<AttachmentForLogs> {
    const attachment = await this.deps.repo.lockAttachmentForShare(tx, attachmentId);
    if (!attachment || attachment.studentId !== studentId) throw Errors.notFound(ATTACHMENT_NOT_FOUND);
    return attachment;
  }

  private requireWritable(attachment: AttachmentForLogs): void {
    if (!WRITABLE_ATTACHMENT_STATUSES.includes(attachment.status)) {
      throw Errors.conflict(
        `Logs can only be written while the attachment is ACTIVE or COMPLETION_PENDING (it is ${attachment.status}).`,
      );
    }
  }

  private async openWindow(tx: Tx, attachment: AttachmentForLogs, periodNumber: number): Promise<PeriodWindow> {
    const window = periodWindow(attachment, periodNumber, await this.scheduleOffset(tx));
    if (!window) throw Errors.notFound(PERIOD_NOT_FOUND);
    if (!hasStarted(window, utcDay(await this.now(tx)))) throw Errors.conflict("This period has not started yet.");
    return window;
  }

  private async scheduleOffset(tx: Tx): Promise<number> {
    const offset = await this.deps.repo.getDeadlineOffsetDays(tx);
    if (offset === null) throw new Error("The reporting schedule is not configured.");
    return offset;
  }

  private async reload(tx: Tx, attachmentId: string, periodNumber: number): Promise<WeeklyLogRecord> {
    const log = await this.deps.repo.findLog(tx, attachmentId, periodNumber);
    if (!log) throw Errors.notFound(LOG_NOT_FOUND);
    return log;
  }

  private studentIdOf(actor: ActorContext): string {
    const studentId = actor.profileIds.student;
    if (!hasRole(actor, "STUDENT") || !studentId) throw Errors.forbidden();
    return studentId;
  }
}
