import type { AttachmentStatus } from "@prisma/client";
import { dbClockNow } from "../../infrastructure/db-clock";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { hasRole, type ActorContext } from "../auth/actor-context";
import { allPeriodWindows, isLate, isMissing, utcDay } from "../weekly-log/weekly-log.periods";
import { Errors } from "../../shared/errors";
import type {
  DashboardPeriodAttachment,
  DashboardRepository,
  DashboardStudentAttachment,
} from "./dashboard.repository";

export const DASHBOARD_LIST_LIMIT = 20;
export const DASHBOARD_ATTENTION_SCAN_LIMIT = 200;

export interface DashboardList<T> {
  count: number;
  items: T[];
  truncated: boolean;
}

export interface DashboardServiceDeps {
  repo: DashboardRepository;
  runTx: TxRunner;
  startingSoonDays: number;
  now?: (tx: Tx) => Promise<Date>;
}

const WRITABLE_STATUSES: readonly AttachmentStatus[] = ["ACTIVE", "COMPLETION_PENDING"];
const PERIOD_STATUSES: readonly AttachmentStatus[] = ["ACTIVE", "COMPLETION_PENDING", "ENDED_EARLY"];
const DAY_MS = 86_400_000;

function listOf<T>(items: readonly T[], count = items.length): DashboardList<T> {
  const capped = items.slice(0, DASHBOARD_LIST_LIMIT);
  return { count, items: capped, truncated: count > capped.length };
}

function periodItems(
  attachment: Pick<DashboardPeriodAttachment, "id" | "startDate" | "endDate" | "reportingPeriodLengthDays" | "weeklyLogs">,
  today: Date,
  deadlineOffsetDays: number,
) {
  const logByPeriod = new Map(attachment.weeklyLogs.map((log) => [log.periodNumber, log]));
  const missing: { attachmentId: string; periodNumber: number; deadline: Date }[] = [];
  const late: { attachmentId: string; periodNumber: number; deadline: Date; submittedAt: Date }[] = [];

  for (const window of allPeriodWindows(attachment, deadlineOffsetDays)) {
    const log = logByPeriod.get(window.periodNumber);
    if (isMissing(window, today, (log?.versions.length ?? 0) > 0)) {
      missing.push({ attachmentId: attachment.id, periodNumber: window.periodNumber, deadline: window.deadline });
    }
    const submittedAt = log?.versions[0]?.savedAt ?? null;
    if (submittedAt && isLate(window, submittedAt)) {
      late.push({ attachmentId: attachment.id, periodNumber: window.periodNumber, deadline: window.deadline, submittedAt });
    }
  }
  return { missing, late };
}

function statusCounts(rows: readonly { status: AttachmentStatus; count: number }[]): Record<AttachmentStatus, number> {
  const counts: Record<AttachmentStatus, number> = {
    CONFIRMED: 0,
    ACTIVE: 0,
    COMPLETION_PENDING: 0,
    COMPLETED: 0,
    ENDED_EARLY: 0,
  };
  for (const row of rows) counts[row.status] = row.count;
  return counts;
}

function displayStudent(attachment: DashboardPeriodAttachment) {
  return {
    name: attachment.student.user.name,
    registrationNumber: attachment.student.registrationNumber,
  };
}

export class DashboardService {
  private readonly now: (tx: Tx) => Promise<Date>;

  constructor(private readonly deps: DashboardServiceDeps) {
    if (!Number.isInteger(deps.startingSoonDays) || deps.startingSoonDays < 0) {
      throw new RangeError("startingSoonDays must be a non-negative integer.");
    }
    this.now = deps.now ?? dbClockNow;
  }

  async student(actor: ActorContext) {
    const studentId = this.requireProfile(actor, "STUDENT", actor.profileIds.student);
    return this.deps.runTx(async (tx) => {
      const now = await this.now(tx);
      const today = utcDay(now);
      const snapshot = await this.deps.repo.getStudentSnapshot(tx, studentId);
      const current = snapshot.currentAttachment;
      const hasPeriods = current !== null && PERIOD_STATUSES.includes(current.status);
      const deadlineOffsetDays = hasPeriods ? await this.deadlineOffset(tx) : 0;
      const currentPeriods =
        current && hasPeriods ? periodItems(current, today, deadlineOffsetDays) : { missing: [], late: [] };
      const revisionLogs =
        current && WRITABLE_STATUSES.includes(current.status)
          ? current.weeklyLogs
              .filter((log) => log.status === "NEEDS_REVISION")
              .map((log) => ({
                attachmentId: log.attachmentId,
                periodNumber: log.periodNumber,
                updatedAt: log.updatedAt,
                organizationName: current.organization.name,
              }))
          : [];

      const documentParent = current
        ? {
            application: current.application.documents,
            attachment: current.documents,
          }
        : {
            application: snapshot.pendingApplication?.documents ?? [],
            attachment: [],
          };
      const missingDocuments = snapshot.requiredTypes
        .filter((type) => {
          const documents = type.category === "APPLICATION_SUPPORTING" ? documentParent.application : documentParent.attachment;
          return !documents.some((document) => document.documentType.id === type.id && document.versions.length > 0);
        })
        .map((type) => ({
          parent: type.category === "APPLICATION_SUPPORTING" ? "application" as const : "attachment" as const,
          typeCode: type.code,
          name: type.name,
        }));

      return {
        currentAttachment: current
          ? {
              id: current.id,
              status: current.status,
              startDate: current.startDate,
              endDate: current.endDate,
              organizationName: current.organization.name,
              universitySupervisorName: current.universitySupervisor?.user.name ?? null,
            }
          : null,
        missingPeriods: listOf(currentPeriods.missing),
        latePeriods: listOf(currentPeriods.late),
        logsNeedingRevision: listOf(revisionLogs),
        visitsAwaitingAcknowledgement: listOf(snapshot.visits, snapshot.visitCount),
        incompleteRequiredDocuments: listOf(missingDocuments),
        unreadNotifications: snapshot.unreadNotifications,
        finalEvaluationAvailable: snapshot.finalEvaluationAvailable,
      };
    });
  }

  async university(actor: ActorContext) {
    const supervisorId = this.requireProfile(actor, "UNIVERSITY_SUPERVISOR", actor.profileIds.universitySupervisor);
    return this.deps.runTx(async (tx) => {
      const now = await this.now(tx);
      const snapshot = await this.deps.repo.getUniversitySnapshot(tx, supervisorId);
      const hasPeriods = snapshot.attachments.some((attachment) => PERIOD_STATUSES.includes(attachment.status));
      const deadlineOffsetDays = hasPeriods ? await this.deadlineOffset(tx) : 0;
      const missingAttachments = snapshot.attachments
        .filter((attachment) => PERIOD_STATUSES.includes(attachment.status))
        .map((attachment) => ({
          attachment,
          missing: periodItems(attachment, utcDay(now), deadlineOffsetDays).missing,
        }))
        .filter((item) => item.missing.length > 0)
        .map(({ attachment, missing }) => ({
          attachmentId: attachment.id,
          status: attachment.status,
          organizationName: attachment.organization.name,
          student: displayStudent(attachment),
          missingPeriodCount: missing.length,
          periods: missing.slice(0, 5).map(({ periodNumber, deadline }) => ({ periodNumber, deadline })),
        }))
        .sort((a, b) => b.missingPeriodCount - a.missingPeriodCount || a.attachmentId.localeCompare(b.attachmentId));

      return {
        attachmentsByStatus: statusCounts(snapshot.attachmentStatusCounts),
        assignedAttachments: listOf(
          snapshot.attachments.map((attachment) => ({
            attachmentId: attachment.id,
            status: attachment.status,
            startDate: attachment.startDate,
            endDate: attachment.endDate,
            organizationName: attachment.organization.name,
            student: displayStudent(attachment),
          })),
        ),
        logsAwaitingReview: listOf(
          snapshot.awaitingReview.map((log) => ({
            logId: log.id,
            attachmentId: log.attachmentId,
            periodNumber: log.periodNumber,
            queuedAt: log.updatedAt,
            organizationName: log.attachment.organization.name,
            student: {
              name: log.attachment.student.user.name,
              registrationNumber: log.attachment.student.registrationNumber,
            },
          })),
          snapshot.awaitingReviewCount,
        ),
        attachmentsWithMissingPeriods: listOf(missingAttachments),
        completionPendingAwaitingFinalEvaluation: listOf(
          snapshot.finalEvaluations.map((attachment) => ({
            attachmentId: attachment.id,
            startDate: attachment.startDate,
            endDate: attachment.endDate,
            organizationName: attachment.organization.name,
            student: {
              name: attachment.student.user.name,
              registrationNumber: attachment.student.registrationNumber,
            },
          })),
          snapshot.finalEvaluationCount,
        ),
      };
    });
  }

  async organization(actor: ActorContext) {
    if (!hasRole(actor, "ORGANIZATION_SUPERVISOR")) throw Errors.forbidden();
    const scope = {
      profileIds: actor.profileIds.organizationSupervisor.map((profile) => profile.profileId),
      organizationIds: actor.profileIds.organizationSupervisor.map((profile) => profile.organizationId),
    };
    return this.deps.runTx(async (tx) => {
      const today = utcDay(await this.now(tx));
      const snapshot = await this.deps.repo.getOrganizationSnapshot(tx, scope, today);
      return {
        approvedApplicationsToClaim: listOf(snapshot.approvedApplications, snapshot.approvedApplicationCount),
        claimedApplicationsAwaitingDecision: listOf(snapshot.claimedApplications, snapshot.claimedApplicationCount),
        attachmentsByStatus: statusCounts(snapshot.attachmentStatusCounts),
        assignedAttachments: listOf(
          snapshot.assignedAttachments.map((attachment) => ({
            attachmentId: attachment.id,
            status: attachment.status,
            startDate: attachment.startDate,
            endDate: attachment.endDate,
            organizationName: attachment.organization.name,
            student: {
              name: attachment.student.user.name,
              registrationNumber: attachment.student.registrationNumber,
            },
          })),
          snapshot.assignedAttachmentCount,
        ),
        submittedLogsNotVerified: listOf(snapshot.unverifiedLogs, snapshot.unverifiedLogCount),
        pastEndDateWithoutIndustryEvaluation: listOf(
          snapshot.missingIndustryEvaluations.map((attachment) => ({
            attachmentId: attachment.id,
            status: attachment.status,
            startDate: attachment.startDate,
            endDate: attachment.endDate,
            organizationName: attachment.organization.name,
            student: {
              name: attachment.student.user.name,
              registrationNumber: attachment.student.registrationNumber,
            },
          })),
          snapshot.missingIndustryEvaluationCount,
        ),
      };
    });
  }

  async admin(actor: ActorContext) {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
    return this.deps.runTx(async (tx) => {
      const now = await this.now(tx);
      const today = utcDay(now);
      const deadlineOffsetDays = await this.deadlineOffset(tx);
      const snapshot = await this.deps.repo.getAdminSnapshot(
        tx,
        today,
        this.deps.startingSoonDays,
        deadlineOffsetDays,
      );
      const scan = snapshot.attentionCandidates.slice(0, DASHBOARD_ATTENTION_SCAN_LIMIT);
      const attentionByStudent = new Map<
        string,
        {
          student: { name: string; registrationNumber: string | null };
          attachmentId: string;
          status: AttachmentStatus;
          organizationName: string;
          missingPeriodCount: number;
          logsNeedingRevisionCount: number;
          finalEvaluationOverdue: boolean;
        }
      >();

      for (const attachment of scan) {
        const periods =
          PERIOD_STATUSES.includes(attachment.status) ? periodItems(attachment, today, deadlineOffsetDays).missing : [];
        const logsNeedingRevisionCount = attachment.weeklyLogs.filter((log) => log.status === "NEEDS_REVISION").length;
        const finalEvaluationOverdue =
          attachment.endDate.getTime() < today.getTime() && attachment.finalEvaluations.length === 0;
        if (periods.length === 0 && logsNeedingRevisionCount === 0 && !finalEvaluationOverdue) continue;
        if (attentionByStudent.has(attachment.studentId)) continue;
        attentionByStudent.set(attachment.studentId, {
          student: displayStudent(attachment),
          attachmentId: attachment.id,
          status: attachment.status,
          organizationName: attachment.organization.name,
          missingPeriodCount: periods.length,
          logsNeedingRevisionCount,
          finalEvaluationOverdue,
        });
      }

      const attentionItems = [...attentionByStudent.values()];
      const attentionTruncated =
        snapshot.attentionCandidateCount > DASHBOARD_ATTENTION_SCAN_LIMIT ||
        snapshot.attentionStudentCount > DASHBOARD_LIST_LIMIT;
      const approvedApplications = snapshot.unclaimedApplications.map((application) => ({
        id: application.id,
        organizationName: application.organization.name,
        student: {
          name: application.student.user.name,
          registrationNumber: application.student.registrationNumber,
        },
        ageDays: application.reviewedAt
          ? Math.max(0, Math.floor((now.getTime() - application.reviewedAt.getTime()) / DAY_MS))
          : null,
      }));

      return {
        applicationsAwaitingReview: listOf(snapshot.applicationsAwaitingReview, snapshot.applicationReviewCount),
        approvedApplicationsUnclaimed: listOf(approvedApplications, snapshot.unclaimedApplicationCount),
        blockedFromStarting: {
          noUniversitySupervisor: listOf(snapshot.blockedNoSupervisor, snapshot.blockedNoSupervisorCount),
          inactiveStudent: listOf(snapshot.blockedInactiveStudent, snapshot.blockedInactiveStudentCount),
        },
        startingSoonWithoutUniversitySupervisor: listOf(snapshot.startingSoon, snapshot.startingSoonCount),
        terminationsAwaitingClearance: listOf(
          snapshot.awaitingClearance.map((termination) => ({
            attachmentId: termination.attachmentId,
            terminatedAt: termination.terminatedAt,
            reasonCategory: termination.reasonCategory,
            organizationName: termination.attachment.organization.name,
            student: {
              name: termination.attachment.student.user.name,
              registrationNumber: termination.attachment.student.registrationNumber,
            },
          })),
          snapshot.clearanceCount,
        ),
        failedOutbox: listOf(snapshot.failedOutbox, snapshot.failedOutboxCount),
        attachmentsByStatus: statusCounts(snapshot.attachmentStatusCounts),
        studentsRequiringAttention: {
          ...listOf(attentionItems, snapshot.attentionStudentCount),
          truncated: attentionTruncated,
          scannedAttachments: scan.length,
          scanLimit: DASHBOARD_ATTENTION_SCAN_LIMIT,
        },
      };
    });
  }

  private async deadlineOffset(tx: Tx): Promise<number> {
    const offset = await this.deps.repo.getDeadlineOffsetDays(tx);
    if (offset === null) throw new Error("The reporting schedule is not configured.");
    return offset;
  }

  private requireProfile(actor: ActorContext, role: "STUDENT" | "UNIVERSITY_SUPERVISOR", profileId: string | undefined) {
    if (!hasRole(actor, role) || !profileId) throw Errors.forbidden();
    return profileId;
  }
}
