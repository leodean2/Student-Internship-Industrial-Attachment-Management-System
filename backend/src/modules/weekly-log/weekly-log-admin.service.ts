import { hasRole, type ActorContext } from "../auth/actor-context";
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
} from "./weekly-log.periods";
import type { AdminAttachment, WeeklyLogAdminRepository } from "./weekly-log-admin.repository";
import type { AdminLogListQuery } from "./weekly-log-admin.validation";

export interface WeeklyLogAdminServiceDeps {
  repo: WeeklyLogAdminRepository;
  runTx: TxRunner;
  now?: (tx: Tx) => Promise<Date>;
}

function toAttachmentView(attachment: AdminAttachment) {
  return {
    attachmentId: attachment.id,
    attachmentStatus: attachment.status,
    organizationName: attachment.organization.name,
    universitySupervisorName: attachment.universitySupervisor?.user.name ?? null,
    student: {
      name: attachment.student.user.name,
      registrationNumber: attachment.student.registrationNumber,
      course: attachment.student.course,
      yearOfStudy: attachment.student.yearOfStudy,
    },
  };
}

function summarize(
  log: { periodNumber: number; status: string; orgVerifiedAt: Date | null; versions: { savedAt: Date }[] },
  attachment: AdminAttachment,
  offset: number,
  today: Date,
) {
  const window = periodWindow(attachment, log.periodNumber, offset);
  const first = log.versions[0]?.savedAt ?? null;
  return {
    periodNumber: log.periodNumber,
    status: log.status,
    verified: log.orgVerifiedAt !== null,
    orgVerifiedAt: log.orgVerifiedAt,
    versionCount: log.versions.length,
    firstSubmittedAt: first,
    lastSubmittedAt: log.versions[log.versions.length - 1]?.savedAt ?? null,
    period: window ? { startDate: window.startDate, endDate: window.endDate, deadline: window.deadline } : null,
    late: window ? isLate(window, first) : false,
    missing: window ? isMissing(window, today, first !== null) : false,
  };
}

export class WeeklyLogAdminService {
  private readonly now: (tx: Tx) => Promise<Date>;

  constructor(private readonly deps: WeeklyLogAdminServiceDeps) {
    this.now = deps.now ?? dbClockNow;
  }

  async list(actor: ActorContext, query: AdminLogListQuery) {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => {
      const offset = await this.offset(tx);
      const today = utcDay(await this.now(tx));
      const rows = await this.deps.repo.listForAdmin(tx, query);
      return rows.map((row) => ({
        logId: row.id,
        createdAt: row.createdAt,
        ...toAttachmentView(row.attachment),
        ...summarize(row, row.attachment, offset, today),
      }));
    });
  }

  async get(actor: ActorContext, attachmentId: string, periodNumber: number) {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => {
      const attachment = await this.attachment(tx, attachmentId);
      const offset = await this.offset(tx);
      const log = await this.deps.repo.findLog(tx, attachmentId, periodNumber);
      if (!log) throw Errors.notFound("Weekly log not found.");
      return {
        ...toAttachmentView(attachment),
        ...summarize(log, attachment, offset, utcDay(await this.now(tx))),
        versions: log.versions.map((version) => ({
          versionNumber: version.versionNumber,
          savedAt: version.savedAt,
          activities: version.activities,
          skillsLearned: version.skillsLearned,
          challenges: version.challenges,
          reflection: version.reflection,
        })),
      };
    });
  }

  async periods(actor: ActorContext, attachmentId: string) {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => {
      const attachment = await this.attachment(tx, attachmentId);
      const offset = await this.offset(tx);
      const today = utcDay(await this.now(tx));
      const logs = new Map(
        (await this.deps.repo.listLogs(tx, attachmentId)).map((log) => [log.periodNumber, log]),
      );
      return {
        ...toAttachmentView(attachment),
        periods: allPeriodWindows(attachment, offset).map((window) => {
          const log = logs.get(window.periodNumber);
          const first = log?.versions[0]?.savedAt ?? null;
          return {
            periodNumber: window.periodNumber,
            startDate: window.startDate,
            endDate: window.endDate,
            deadline: window.deadline,
            state: log?.status ?? (hasStarted(window, today) ? "NOT_WRITTEN" : "NOT_STARTED"),
            missing: isMissing(window, today, first !== null),
            late: isLate(window, first),
            verified: log?.orgVerifiedAt != null,
            versionCount: log?.versions.length ?? 0,
          };
        }),
      };
    });
  }

  private async attachment(tx: Tx, id: string): Promise<AdminAttachment> {
    const attachment = await this.deps.repo.findAttachmentForAdmin(tx, id);
    if (!attachment) throw Errors.notFound("Attachment not found.");
    return attachment;
  }

  private async offset(tx: Tx): Promise<number> {
    const offset = await this.deps.repo.getDeadlineOffsetDays(tx);
    if (offset === null) throw new Error("The reporting schedule is not configured.");
    return offset;
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
