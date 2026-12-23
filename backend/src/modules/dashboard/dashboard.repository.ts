import type { AttachmentStatus, DocumentCategory, Prisma } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";

const periodLogSelect = {
  id: true,
  attachmentId: true,
  periodNumber: true,
  status: true,
  orgVerifiedAt: true,
  updatedAt: true,
  versions: {
    select: { savedAt: true },
    orderBy: { versionNumber: "asc" },
  },
} as const;

const documentSelect = {
  documentType: { select: { id: true, category: true, code: true, name: true, isRequired: true, isActive: true } },
  versions: { where: { isCurrent: true }, select: { id: true }, take: 1 },
} as const;

const periodAttachmentSelect = {
  id: true,
  status: true,
  studentId: true,
  startDate: true,
  endDate: true,
  reportingPeriodLengthDays: true,
  organization: { select: { name: true } },
  student: {
    select: {
      registrationNumber: true,
      user: { select: { name: true } },
    },
  },
  weeklyLogs: { select: periodLogSelect },
} as const;

const studentAttachmentSelect = {
  ...periodAttachmentSelect,
  applicationId: true,
  universitySupervisor: { select: { user: { select: { name: true } } } },
  documents: { select: documentSelect },
  application: { select: { documents: { select: documentSelect } } },
} as const;

const studentApplicationSelect = {
  id: true,
  status: true,
  documents: { select: documentSelect },
} as const;

const attentionAttachmentSelect = {
  ...periodAttachmentSelect,
  finalEvaluations: {
    where: { status: "FINALIZED", supersededAt: null },
    select: { id: true },
    take: 1,
  },
} as const;

const periodAttachmentStatuses: AttachmentStatus[] = ["ACTIVE", "COMPLETION_PENDING", "ENDED_EARLY"];

export type DashboardPeriodAttachment = Prisma.AttachmentGetPayload<{ select: typeof periodAttachmentSelect }>;
export type DashboardStudentAttachment = Prisma.AttachmentGetPayload<{ select: typeof studentAttachmentSelect }>;
export type DashboardStudentApplication = Prisma.AttachmentApplicationGetPayload<{
  select: typeof studentApplicationSelect;
}>;
export type DashboardAttentionAttachment = Prisma.AttachmentGetPayload<{ select: typeof attentionAttachmentSelect }>;

export interface DashboardStudentSnapshot {
  currentAttachment: DashboardStudentAttachment | null;
  pendingApplication: DashboardStudentApplication | null;
  requiredTypes: { id: string; category: DocumentCategory; code: string; name: string }[];
  visits: {
    id: string;
    attachmentId: string;
    visitDate: Date;
    summary: string;
    organizationName: string;
  }[];
  visitCount: number;
  unreadNotifications: number;
  finalEvaluationAvailable: boolean;
}

export interface DashboardUniversitySnapshot {
  attachments: DashboardPeriodAttachment[];
  attachmentStatusCounts: { status: AttachmentStatus; count: number }[];
  awaitingReviewCount: number;
  awaitingReview: {
    id: string;
    attachmentId: string;
    periodNumber: number;
    updatedAt: Date;
    attachment: {
      startDate: Date;
      endDate: Date;
      reportingPeriodLengthDays: number;
      organization: { name: string };
      student: { registrationNumber: string | null; user: { name: string } };
    };
  }[];
  finalEvaluationCount: number;
  finalEvaluations: {
    id: string;
    status: AttachmentStatus;
    startDate: Date;
    endDate: Date;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string } };
  }[];
}

export interface DashboardOrganizationSnapshot {
  approvedApplicationCount: number;
  approvedApplications: {
    id: string;
    createdAt: Date;
    organization: { name: string };
    student: { user: { name: string } };
  }[];
  claimedApplicationCount: number;
  claimedApplications: {
    id: string;
    claimedAt: Date | null;
    organization: { name: string };
    student: { user: { name: string } };
  }[];
  assignedAttachmentCount: number;
  assignedAttachments: {
    id: string;
    status: AttachmentStatus;
    startDate: Date;
    endDate: Date;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string } };
  }[];
  attachmentStatusCounts: { status: AttachmentStatus; count: number }[];
  unverifiedLogCount: number;
  unverifiedLogs: {
    id: string;
    attachmentId: string;
    periodNumber: number;
    status: string;
    updatedAt: Date;
    attachment: {
      organization: { name: string };
      student: { user: { name: string } };
    };
  }[];
  missingIndustryEvaluationCount: number;
  missingIndustryEvaluations: {
    id: string;
    startDate: Date;
    endDate: Date;
    status: AttachmentStatus;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string } };
  }[];
}

export interface DashboardAdminSnapshot {
  applicationReviewCount: number;
  applicationsAwaitingReview: {
    id: string;
    createdAt: Date;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string } };
  }[];
  unclaimedApplicationCount: number;
  unclaimedApplications: {
    id: string;
    reviewedAt: Date | null;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string } };
  }[];
  blockedNoSupervisorCount: number;
  blockedNoSupervisor: {
    id: string;
    startDate: Date;
    endDate: Date;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string; status: string } };
  }[];
  blockedInactiveStudentCount: number;
  blockedInactiveStudent: {
    id: string;
    startDate: Date;
    endDate: Date;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string; status: string } };
  }[];
  startingSoonCount: number;
  startingSoon: {
    id: string;
    startDate: Date;
    endDate: Date;
    organization: { name: string };
    student: { registrationNumber: string | null; user: { name: string; status: string } };
  }[];
  clearanceCount: number;
  awaitingClearance: {
    attachmentId: string;
    terminatedAt: Date;
    reasonCategory: { code: string; name: string };
    attachment: {
      organization: { name: string };
      student: { registrationNumber: string | null; user: { name: string } };
    };
  }[];
  failedOutboxCount: number;
  failedOutbox: { id: string; templateType: string; createdAt: Date; attempts: number }[];
  attachmentStatusCounts: { status: AttachmentStatus; count: number }[];
  attentionCandidateCount: number;
  attentionStudentCount: number;
  attentionCandidates: DashboardAttentionAttachment[];
}

export interface DashboardRepository {
  getStudentSnapshot(tx: Tx, studentId: string): Promise<DashboardStudentSnapshot>;
  getDeadlineOffsetDays(tx: Tx): Promise<number | null>;
  getUniversitySnapshot(tx: Tx, supervisorId: string): Promise<DashboardUniversitySnapshot>;
  getOrganizationSnapshot(
    tx: Tx,
    scope: { profileIds: string[]; organizationIds: string[] },
    today: Date,
  ): Promise<DashboardOrganizationSnapshot>;
  getAdminSnapshot(
    tx: Tx,
    today: Date,
    startingSoonDays: number,
    deadlineOffsetDays: number,
  ): Promise<DashboardAdminSnapshot>;
}

const pageLimit = 21;
const applicationStudentSelect = {
  registrationNumber: true,
  user: { select: { name: true } },
} as const;

export class PrismaDashboardRepository implements DashboardRepository {
  async getStudentSnapshot(tx: Tx, studentId: string): Promise<DashboardStudentSnapshot> {
    const activeApplicationStatuses = ["ADMIN_CREATED", "DRAFT", "SUBMITTED", "UNDER_REVIEW", "APPROVED"] as const;
    const profile = await tx.studentProfile.findUniqueOrThrow({ where: { id: studentId }, select: { userId: true } });
    const [
      currentAttachment,
      pendingApplication,
      requiredTypes,
      visits,
      visitCount,
      unreadNotifications,
      finalEvaluationCount,
    ] = await Promise.all([
      tx.attachment.findFirst({
        where: { studentId },
        select: studentAttachmentSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      tx.attachmentApplication.findFirst({
        where: { studentId, status: { in: [...activeApplicationStatuses] } },
        select: studentApplicationSelect,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      }),
      tx.documentTypeConfig.findMany({
        where: { isActive: true, isRequired: true },
        select: { id: true, category: true, code: true, name: true },
        orderBy: [{ category: "asc" }, { code: "asc" }, { id: "asc" }],
      }),
      tx.supervisionVisit.findMany({
        where: { studentAcknowledgedAt: null, attachment: { studentId } },
        select: {
          id: true,
          attachmentId: true,
          visitDate: true,
          summary: true,
          attachment: { select: { organization: { select: { name: true } } } },
        },
        orderBy: [{ visitDate: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.supervisionVisit.count({ where: { studentAcknowledgedAt: null, attachment: { studentId } } }),
      tx.notification.count({ where: { recipientUserId: profile.userId, readAt: null } }),
      tx.finalEvaluation.count({
        where: {
          status: "FINALIZED",
          supersededAt: null,
          attachment: { studentId },
        },
      }),
    ]);

    return {
      currentAttachment,
      pendingApplication,
      requiredTypes,
      visits: visits.map((visit) => ({
        id: visit.id,
        attachmentId: visit.attachmentId,
        visitDate: visit.visitDate,
        summary: visit.summary,
        organizationName: visit.attachment.organization.name,
      })),
      visitCount,
      unreadNotifications,
      finalEvaluationAvailable: finalEvaluationCount > 0,
    };
  }

  async getDeadlineOffsetDays(tx: Tx): Promise<number | null> {
    const schedule = await tx.reportingScheduleConfig.findUnique({
      where: { id: 1 },
      select: { submissionDeadlineOffsetDays: true },
    });
    return schedule?.submissionDeadlineOffsetDays ?? null;
  }

  async getUniversitySnapshot(tx: Tx, supervisorId: string): Promise<DashboardUniversitySnapshot> {
    const [
      attachments,
      attachmentStatusCounts,
      awaitingReviewCount,
      awaitingReview,
      finalEvaluationCount,
      finalEvaluations,
    ] = await Promise.all([
      tx.attachment.findMany({
        where: { universitySupervisorId: supervisorId },
        select: periodAttachmentSelect,
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
      }),
      tx.attachment.groupBy({
        by: ["status"],
        where: { universitySupervisorId: supervisorId },
        _count: { _all: true },
      }),
      tx.weeklyLog.count({
        where: {
          status: "SUBMITTED",
          attachment: { universitySupervisorId: supervisorId, status: { in: periodAttachmentStatuses } },
        },
      }),
      tx.weeklyLog.findMany({
        where: {
          status: "SUBMITTED",
          attachment: { universitySupervisorId: supervisorId, status: { in: periodAttachmentStatuses } },
        },
        select: {
          id: true,
          attachmentId: true,
          periodNumber: true,
          updatedAt: true,
          attachment: {
            select: {
              startDate: true,
              endDate: true,
              reportingPeriodLengthDays: true,
              organization: { select: { name: true } },
              student: { select: applicationStudentSelect },
            },
          },
        },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.count({
        where: {
          universitySupervisorId: supervisorId,
          status: "COMPLETION_PENDING",
          finalEvaluations: { none: { status: "FINALIZED", supersededAt: null } },
        },
      }),
      tx.attachment.findMany({
        where: {
          universitySupervisorId: supervisorId,
          status: "COMPLETION_PENDING",
          finalEvaluations: { none: { status: "FINALIZED", supersededAt: null } },
        },
        select: {
          id: true,
          status: true,
          startDate: true,
          endDate: true,
          organization: { select: { name: true } },
          student: { select: applicationStudentSelect },
        },
        orderBy: [{ endDate: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
    ]);

    return {
      attachments,
      attachmentStatusCounts: attachmentStatusCounts.map((row) => ({ status: row.status, count: row._count._all })),
      awaitingReviewCount,
      awaitingReview,
      finalEvaluationCount,
      finalEvaluations,
    };
  }

  async getOrganizationSnapshot(
    tx: Tx,
    scope: { profileIds: string[]; organizationIds: string[] },
    today: Date,
  ): Promise<DashboardOrganizationSnapshot> {
    const [
      approvedApplicationCount,
      approvedApplications,
      claimedApplicationCount,
      claimedApplications,
      assignedAttachmentCount,
      assignedAttachments,
      attachmentStatusCounts,
      unverifiedLogCount,
      unverifiedLogs,
      missingIndustryEvaluationCount,
      missingIndustryEvaluations,
    ] = await Promise.all([
      tx.attachmentApplication.count({ where: { status: "APPROVED", organizationId: { in: scope.organizationIds } } }),
      tx.attachmentApplication.findMany({
        where: { status: "APPROVED", organizationId: { in: scope.organizationIds } },
        select: {
          id: true,
          createdAt: true,
          organization: { select: { name: true } },
          student: { select: { user: { select: { name: true } } } },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachmentApplication.count({
        where: { status: "CLAIMED", claimedBySupervisorId: { in: scope.profileIds } },
      }),
      tx.attachmentApplication.findMany({
        where: { status: "CLAIMED", claimedBySupervisorId: { in: scope.profileIds } },
        select: {
          id: true,
          claimedAt: true,
          organization: { select: { name: true } },
          student: { select: { user: { select: { name: true } } } },
        },
        orderBy: [{ claimedAt: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.count({ where: { organizationSupervisorId: { in: scope.profileIds } } }),
      tx.attachment.findMany({
        where: { organizationSupervisorId: { in: scope.profileIds } },
        select: {
          id: true,
          status: true,
          startDate: true,
          endDate: true,
          organization: { select: { name: true } },
          student: { select: applicationStudentSelect },
        },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.groupBy({
        by: ["status"],
        where: { organizationSupervisorId: { in: scope.profileIds } },
        _count: { _all: true },
      }),
      tx.weeklyLog.count({
        where: {
          orgVerifiedAt: null,
          status: { in: ["SUBMITTED", "REVIEWED"] },
          attachment: {
            organizationSupervisorId: { in: scope.profileIds },
            status: { in: periodAttachmentStatuses },
          },
        },
      }),
      tx.weeklyLog.findMany({
        where: {
          orgVerifiedAt: null,
          status: { in: ["SUBMITTED", "REVIEWED"] },
          attachment: {
            organizationSupervisorId: { in: scope.profileIds },
            status: { in: periodAttachmentStatuses },
          },
        },
        select: {
          id: true,
          attachmentId: true,
          periodNumber: true,
          status: true,
          updatedAt: true,
          attachment: {
            select: {
              organization: { select: { name: true } },
              student: { select: { user: { select: { name: true } } } },
            },
          },
        },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.count({
        where: {
          organizationSupervisorId: { in: scope.profileIds },
          status: { in: ["ACTIVE", "COMPLETION_PENDING"] },
          endDate: { lt: today },
          industryEvaluation: null,
        },
      }),
      tx.attachment.findMany({
        where: {
          organizationSupervisorId: { in: scope.profileIds },
          status: { in: ["ACTIVE", "COMPLETION_PENDING"] },
          endDate: { lt: today },
          industryEvaluation: null,
        },
        select: {
          id: true,
          startDate: true,
          endDate: true,
          status: true,
          organization: { select: { name: true } },
          student: { select: applicationStudentSelect },
        },
        orderBy: [{ endDate: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
    ]);

    return {
      approvedApplicationCount,
      approvedApplications,
      claimedApplicationCount,
      claimedApplications,
      assignedAttachmentCount,
      assignedAttachments,
      attachmentStatusCounts: attachmentStatusCounts.map((row) => ({ status: row.status, count: row._count._all })),
      unverifiedLogCount,
      unverifiedLogs,
      missingIndustryEvaluationCount,
      missingIndustryEvaluations,
    };
  }

  async getAdminSnapshot(
    tx: Tx,
    today: Date,
    startingSoonDays: number,
    deadlineOffsetDays: number,
  ): Promise<DashboardAdminSnapshot> {
    const throughDate = new Date(today.getTime() + startingSoonDays * 86_400_000);
    const blockedWhere = { status: "CONFIRMED" as const, startDate: { lte: today } };
    const noSupervisorWhere = { ...blockedWhere, universitySupervisorId: null };
    const inactiveStudentWhere = {
      ...blockedWhere,
      universitySupervisorId: { not: null },
      student: { user: { status: { not: "ACTIVE" as const } } },
    };
    const startingSoonWhere = {
      status: "CONFIRMED" as const,
      universitySupervisorId: null,
      startDate: { lte: throughDate },
    };
    const clearanceWhere = {
      clearanceGrantedAt: null,
      reasonCategory: { requiresAdminClearanceForReapplication: true },
    };
    const failedOutboxWhere = { status: "FAILED" as const };
    const attentionWhere = { status: { in: ["ACTIVE", "COMPLETION_PENDING"] as AttachmentStatus[] } };

    const [
      applicationReviewCount,
      applicationsAwaitingReview,
      unclaimedApplicationCount,
      unclaimedApplications,
      blockedNoSupervisorCount,
      blockedNoSupervisor,
      blockedInactiveStudentCount,
      blockedInactiveStudent,
      startingSoonCount,
      startingSoon,
      clearanceCount,
      awaitingClearance,
      failedOutboxCount,
      failedOutbox,
      attachmentStatusCounts,
      attentionCandidateCount,
      attentionStudentCount,
      attentionCandidates,
    ] = await Promise.all([
      tx.attachmentApplication.count({ where: { status: "UNDER_REVIEW" } }),
      tx.attachmentApplication.findMany({
        where: { status: "UNDER_REVIEW" },
        select: {
          id: true,
          createdAt: true,
          organization: { select: { name: true } },
          student: { select: applicationStudentSelect },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachmentApplication.count({ where: { status: "APPROVED" } }),
      tx.attachmentApplication.findMany({
        where: { status: "APPROVED" },
        select: {
          id: true,
          reviewedAt: true,
          organization: { select: { name: true } },
          student: { select: applicationStudentSelect },
        },
        orderBy: [{ reviewedAt: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.count({ where: noSupervisorWhere }),
      tx.attachment.findMany({
        where: noSupervisorWhere,
        select: {
          id: true,
          startDate: true,
          endDate: true,
          organization: { select: { name: true } },
          student: {
            select: {
              registrationNumber: true,
              user: { select: { name: true, status: true } },
            },
          },
        },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.count({ where: inactiveStudentWhere }),
      tx.attachment.findMany({
        where: inactiveStudentWhere,
        select: {
          id: true,
          startDate: true,
          endDate: true,
          organization: { select: { name: true } },
          student: {
            select: {
              registrationNumber: true,
              user: { select: { name: true, status: true } },
            },
          },
        },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.count({ where: startingSoonWhere }),
      tx.attachment.findMany({
        where: startingSoonWhere,
        select: {
          id: true,
          startDate: true,
          endDate: true,
          organization: { select: { name: true } },
          student: {
            select: {
              registrationNumber: true,
              user: { select: { name: true, status: true } },
            },
          },
        },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.terminationRecord.count({ where: clearanceWhere }),
      tx.terminationRecord.findMany({
        where: clearanceWhere,
        select: {
          attachmentId: true,
          terminatedAt: true,
          reasonCategory: { select: { code: true, name: true } },
          attachment: {
            select: {
              organization: { select: { name: true } },
              student: { select: applicationStudentSelect },
            },
          },
        },
        orderBy: [{ terminatedAt: "asc" }, { attachmentId: "asc" }],
        take: pageLimit,
      }),
      tx.emailOutbox.count({ where: failedOutboxWhere }),
      tx.emailOutbox.findMany({
        where: failedOutboxWhere,
        select: { id: true, templateType: true, createdAt: true, attempts: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: pageLimit,
      }),
      tx.attachment.groupBy({ by: ["status"], _count: { _all: true } }),
      tx.attachment.count({ where: attentionWhere }),
      this.countAttentionStudents(tx, today, deadlineOffsetDays),
      tx.attachment.findMany({
        where: attentionWhere,
        select: attentionAttachmentSelect,
        orderBy: [{ endDate: "asc" }, { id: "asc" }],
        take: 201,
      }),
    ]);

    return {
      applicationReviewCount,
      applicationsAwaitingReview,
      unclaimedApplicationCount,
      unclaimedApplications,
      blockedNoSupervisorCount,
      blockedNoSupervisor,
      blockedInactiveStudentCount,
      blockedInactiveStudent,
      startingSoonCount,
      startingSoon,
      clearanceCount,
      awaitingClearance,
      failedOutboxCount,
      failedOutbox,
      attachmentStatusCounts: attachmentStatusCounts.map((row) => ({ status: row.status, count: row._count._all })),
      attentionCandidateCount,
      attentionStudentCount,
      attentionCandidates,
    };
  }

  private async countAttentionStudents(tx: Tx, today: Date, deadlineOffsetDays: number): Promise<number> {
    const todayText = today.toISOString().slice(0, 10);
    const rows = await tx.$queryRaw<{ count: number }[]>`
      SELECT COUNT(DISTINCT a."studentId")::int AS count
        FROM attachments a
       WHERE a.status IN ('ACTIVE', 'COMPLETION_PENDING')
         AND (
           EXISTS (
             SELECT 1 FROM weekly_logs wl
              WHERE wl."attachmentId" = a.id AND wl.status = 'NEEDS_REVISION'
           )
           OR (
             a."endDate" < ${todayText}::date
             AND NOT EXISTS (
               SELECT 1 FROM final_evaluations fe
                WHERE fe."attachmentId" = a.id
                  AND fe.status = 'FINALIZED'
                  AND fe."supersededAt" IS NULL
             )
           )
           OR EXISTS (
             SELECT 1
               FROM generate_series(
                 1,
                 CEIL(
                   ((a."endDate"::date - a."startDate"::date + 1)::numeric)
                   / a."reportingPeriodLengthDays"
                 )::int
               ) AS p("periodNumber")
              WHERE LEAST(
                      a."startDate"::date + (p."periodNumber" - 1) * a."reportingPeriodLengthDays"
                        + a."reportingPeriodLengthDays" - 1,
                      a."endDate"::date
                    ) + ${deadlineOffsetDays}::int < ${todayText}::date
                AND NOT EXISTS (
                  SELECT 1
                    FROM weekly_logs wl
                    JOIN weekly_log_versions wlv ON wlv."weeklyLogId" = wl.id
                   WHERE wl."attachmentId" = a.id
                     AND wl."periodNumber" = p."periodNumber"
                )
           )
         )`;
    const count = rows[0]?.count;
    if (count === undefined) throw new Error("Dashboard attention count query returned no result.");
    return count;
  }
}
