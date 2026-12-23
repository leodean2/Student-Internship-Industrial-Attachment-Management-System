import { describe, expect, it, vi } from "vitest";
import type { Tx } from "../../src/infrastructure/transaction";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import {
  DASHBOARD_ATTENTION_SCAN_LIMIT,
  DashboardService,
} from "../../src/modules/dashboard/dashboard.service";
import type {
  DashboardAdminSnapshot,
  DashboardAttentionAttachment,
  DashboardRepository,
  DashboardStudentAttachment,
  DashboardStudentSnapshot,
  DashboardUniversitySnapshot,
  DashboardOrganizationSnapshot,
} from "../../src/modules/dashboard/dashboard.repository";

const today = new Date("2026-07-10T00:00:00.000Z");
const instant = new Date("2026-07-10T23:30:00.000Z");

function studentAttachment(): DashboardStudentAttachment {
  return {
    id: "attachment-student",
    applicationId: "application-student",
    status: "ACTIVE",
    studentId: "student-profile",
    startDate: new Date("2026-07-01T00:00:00.000Z"),
    endDate: new Date("2026-07-21T00:00:00.000Z"),
    reportingPeriodLengthDays: 7,
    organization: { name: "Example Organization" },
    student: { registrationNumber: "REG-1", user: { name: "Student One" } },
    universitySupervisor: { user: { name: "Supervisor One" } },
    weeklyLogs: [
      {
        id: "log-missing",
        attachmentId: "attachment-student",
        periodNumber: 1,
        status: "DRAFT",
        orgVerifiedAt: null,
        updatedAt: today,
        versions: [],
      },
      {
        id: "log-late",
        attachmentId: "attachment-student",
        periodNumber: 2,
        status: "SUBMITTED",
        orgVerifiedAt: null,
        updatedAt: today,
        versions: [{ savedAt: new Date("2026-07-18T12:00:00.000Z") }],
      },
    ],
    documents: [],
    application: { documents: [] },
  };
}

function emptyAdminSnapshot(overrides: Partial<DashboardAdminSnapshot> = {}): DashboardAdminSnapshot {
  return {
    applicationReviewCount: 0,
    applicationsAwaitingReview: [],
    unclaimedApplicationCount: 0,
    unclaimedApplications: [],
    blockedNoSupervisorCount: 0,
    blockedNoSupervisor: [],
    blockedInactiveStudentCount: 0,
    blockedInactiveStudent: [],
    startingSoonCount: 0,
    startingSoon: [],
    clearanceCount: 0,
    awaitingClearance: [],
    failedOutboxCount: 0,
    failedOutbox: [],
    attachmentStatusCounts: [],
    attentionCandidateCount: 0,
    attentionStudentCount: 0,
    attentionCandidates: [],
    ...overrides,
  };
}

function attentionAttachment(input: {
  id: string;
  studentId: string;
  status: "ACTIVE" | "COMPLETION_PENDING";
  endDate: Date;
  logStatus?: "NEEDS_REVISION";
}): DashboardAttentionAttachment {
  return {
    id: input.id,
    status: input.status,
    studentId: input.studentId,
    startDate: new Date("2026-07-01T00:00:00.000Z"),
    endDate: input.endDate,
    reportingPeriodLengthDays: 7,
    organization: { name: "Example Organization" },
    student: { registrationNumber: input.studentId, user: { name: input.studentId } },
    weeklyLogs: input.logStatus
      ? [
          {
            id: `log-${input.id}`,
            attachmentId: input.id,
            periodNumber: 1,
            status: input.logStatus,
            orgVerifiedAt: null,
            updatedAt: today,
            versions: [],
          },
        ]
      : [],
    finalEvaluations: [],
  };
}

const studentSnapshot: DashboardStudentSnapshot = {
  currentAttachment: studentAttachment(),
  pendingApplication: null,
  requiredTypes: [
    { id: "application-type", category: "APPLICATION_SUPPORTING", code: "FORM", name: "Form" },
    { id: "attachment-type", category: "ATTACHMENT_PERIOD", code: "REPORT", name: "Report" },
  ],
  visits: [],
  visitCount: 0,
  unreadNotifications: 2,
  finalEvaluationAvailable: false,
};

function repository(overrides: Partial<DashboardRepository> = {}): DashboardRepository {
  const adminSnapshot = emptyAdminSnapshot();
  return {
    getStudentSnapshot: async () => studentSnapshot,
    getDeadlineOffsetDays: async () => 2,
    getUniversitySnapshot: async (): Promise<DashboardUniversitySnapshot> => ({
      attachments: [],
      attachmentStatusCounts: [],
      awaitingReviewCount: 0,
      awaitingReview: [],
      finalEvaluationCount: 0,
      finalEvaluations: [],
    }),
    getOrganizationSnapshot: async (): Promise<DashboardOrganizationSnapshot> => ({
      approvedApplicationCount: 0,
      approvedApplications: [],
      claimedApplicationCount: 0,
      claimedApplications: [],
      assignedAttachmentCount: 0,
      assignedAttachments: [],
      attachmentStatusCounts: [],
      unverifiedLogCount: 0,
      unverifiedLogs: [],
      missingIndustryEvaluationCount: 0,
      missingIndustryEvaluations: [],
    }),
    getAdminSnapshot: async () => adminSnapshot,
    ...overrides,
  };
}

const runTx = async <T>(work: (tx: Tx) => Promise<T>): Promise<T> => work({} as Tx);

describe("role dashboards", () => {
  it("uses the shared period rules and reports missing, late, and incomplete required documents", async () => {
    const service = new DashboardService({
      repo: repository(),
      runTx,
      startingSoonDays: 7,
      now: async () => instant,
    });
    const actor: ActorContext = {
      userId: "student-user",
      status: "ACTIVE",
      roles: new Set(["STUDENT"]),
      profileIds: { student: "student-profile", organizationSupervisor: [] },
    };

    const dashboard = await service.student(actor);

    expect(dashboard.missingPeriods.items.map((period) => period.periodNumber)).toEqual([1]);
    expect(dashboard.latePeriods.items.map((period) => period.periodNumber)).toEqual([2]);
    expect(dashboard.incompleteRequiredDocuments.items).toEqual([
      { parent: "application", typeCode: "FORM", name: "Form" },
      { parent: "attachment", typeCode: "REPORT", name: "Report" },
    ]);
    expect(dashboard.unreadNotifications).toBe(2);
  });

  it("uses the database UTC date, the configured warning window, and one attention item per student", async () => {
    const adminSnapshot = emptyAdminSnapshot({
      attentionCandidateCount: DASHBOARD_ATTENTION_SCAN_LIMIT + 1,
      attentionStudentCount: 2,
      attentionCandidates: [
        attentionAttachment({
          id: "active-with-revision",
          studentId: "student-one",
          status: "ACTIVE",
          endDate: new Date("2026-07-21T00:00:00.000Z"),
          logStatus: "NEEDS_REVISION",
        }),
        attentionAttachment({
          id: "second-for-same-student",
          studentId: "student-one",
          status: "COMPLETION_PENDING",
          endDate: new Date("2026-07-09T00:00:00.000Z"),
        }),
        attentionAttachment({
          id: "overdue-final-evaluation",
          studentId: "student-two",
          status: "COMPLETION_PENDING",
          endDate: new Date("2026-07-09T00:00:00.000Z"),
        }),
      ],
    });
    const getAdminSnapshot = vi.fn(async () => adminSnapshot);
    const service = new DashboardService({
      repo: repository({ getAdminSnapshot }),
      runTx,
      startingSoonDays: 7,
      now: async () => instant,
    });
    const actor: ActorContext = {
      userId: "admin-user",
      status: "ACTIVE",
      roles: new Set(["ADMIN"]),
      profileIds: { organizationSupervisor: [] },
    };

    const dashboard = await service.admin(actor);

    expect(getAdminSnapshot).toHaveBeenCalledWith(expect.anything(), today, 7, 2);
    expect(dashboard.studentsRequiringAttention.truncated).toBe(true);
    expect(dashboard.studentsRequiringAttention.scannedAttachments).toBe(3);
    expect(dashboard.studentsRequiringAttention.items).toHaveLength(2);
    expect(dashboard.studentsRequiringAttention.count).toBe(2);
    expect(dashboard.studentsRequiringAttention.items[0]).toMatchObject({
      student: { name: "student-one" },
      logsNeedingRevisionCount: 1,
    });
    expect(dashboard.studentsRequiringAttention.items[1]).toMatchObject({
      student: { name: "student-two" },
      finalEvaluationOverdue: true,
    });
  });

  it("truncates the Admin attention list at the public list cap while preserving its full count", async () => {
    const attentionCandidates = Array.from({ length: 21 }, (_, index) =>
      attentionAttachment({
        id: `attention-${index}`,
        studentId: `student-${index}`,
        status: "ACTIVE",
        endDate: new Date("2026-07-21T00:00:00.000Z"),
        logStatus: "NEEDS_REVISION",
      }),
    );
    const service = new DashboardService({
      repo: repository({
        getAdminSnapshot: async () =>
          emptyAdminSnapshot({
            attentionCandidateCount: attentionCandidates.length,
            attentionStudentCount: attentionCandidates.length,
            attentionCandidates,
          }),
      }),
      runTx,
      startingSoonDays: 7,
      now: async () => instant,
    });
    const dashboard = await service.admin({
      userId: "admin-user",
      status: "ACTIVE",
      roles: new Set(["ADMIN"]),
      profileIds: { organizationSupervisor: [] },
    });

    expect(dashboard.studentsRequiringAttention.count).toBe(21);
    expect(dashboard.studentsRequiringAttention.items).toHaveLength(20);
    expect(dashboard.studentsRequiringAttention.truncated).toBe(true);
  });

  it("rejects a negative or fractional starting-soon setting", () => {
    expect(
      () =>
        new DashboardService({
          repo: repository(),
          runTx,
          startingSoonDays: -1,
        }),
    ).toThrow(/non-negative integer/);
    expect(
      () =>
        new DashboardService({
          repo: repository(),
          runTx,
          startingSoonDays: 1.5,
        }),
    ).toThrow(/non-negative integer/);
  });
});
