import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import type { AttachmentStatus, UserStatus } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaDashboardRepository } from "../../src/modules/dashboard/dashboard.repository";
import { DashboardService } from "../../src/modules/dashboard/dashboard.service";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_DASHBOARD_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);

describe.skipIf(!connectionString || !enabled || !disposable)("dashboards on PostgreSQL", () => {
  let prisma: PrismaClient;
  let proposerUserId: string;
  let organizationId: string;
  let organizationSupervisorUserId: string;
  let organizationSupervisorId: string;
  let colleagueOrganizationSupervisorId: string;
  let universitySupervisorUserId: string;
  let universitySupervisorId: string;
  let secondOrganizationId: string;
  let secondOrganizationSupervisorId: string;
  let secondUniversitySupervisorId: string;
  const userIds: string[] = [];
  const studentIds: string[] = [];
  const applicationIds: string[] = [];
  const attachmentIds: string[] = [];
  const finalEvaluationIds: string[] = [];
  const weeklyLogIds: string[] = [];
  const visitIds: string[] = [];
  const terminationCategoryIds: string[] = [];
  const terminationRecordIds: string[] = [];
  const outboxIds: string[] = [];
  const documentTypeIds: string[] = [];
  const fixtures = new Map<string, { attachmentId: string; studentId: string; studentUserId: string }>();

  const actor: ActorContext = {
    userId: "dashboard-admin",
    status: "ACTIVE",
    roles: new Set(["ADMIN"]),
    profileIds: { organizationSupervisor: [] },
  };

  const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);

  async function createUser(label: string, status: UserStatus = "ACTIVE"): Promise<string> {
    const id = randomUUID();
    userIds.push(id);
    await prisma.user.create({
      data: {
        id,
        email: `dashboard-it-${run}-${label}-${id}@example.test`,
        passwordHash: "integration-hash",
        name: `Dashboard ${label}`,
        status,
      },
    });
    return id;
  }

  async function createUnassignedAttachment(
    label: string,
    startDate: Date,
    options: {
      organizationId?: string;
      organizationSupervisorId?: string;
      universitySupervisorId?: string | null;
      status?: AttachmentStatus;
      studentStatus?: UserStatus;
      endDate?: Date;
    } = {},
  ): Promise<string> {
    const studentUserId = await createUser(`student-${label}`, options.studentStatus ?? "ACTIVE");
    const studentId = randomUUID();
    studentIds.push(studentId);
    await prisma.studentProfile.create({
      data: {
        id: studentId,
        userId: studentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `DASH-${run}-${randomUUID().slice(0, 8).toUpperCase()}`,
      },
    });

    const applicationId = randomUUID();
    const attachmentId = randomUUID();
    applicationIds.push(applicationId);
    attachmentIds.push(attachmentId);
    await prisma.attachmentApplication.create({
      data: {
        id: applicationId,
        studentId,
        organizationId: options.organizationId ?? organizationId,
        createdById: studentUserId,
        status: "ACCEPTED",
        reviewedById: proposerUserId,
        reviewedAt: new Date(),
        claimedBySupervisorId: options.organizationSupervisorId ?? organizationSupervisorId,
        claimedAt: new Date(),
      },
    });
    await prisma.attachment.create({
      data: {
        id: attachmentId,
        applicationId,
        studentId,
        organizationId: options.organizationId ?? organizationId,
        organizationSupervisorId: options.organizationSupervisorId ?? organizationSupervisorId,
        universitySupervisorId: options.universitySupervisorId,
        status: options.status ?? "CONFIRMED",
        startDate,
        endDate: options.endDate ?? addDays(startDate, 21),
        reportingPeriodLengthDays: 7,
      },
    });
    fixtures.set(label, { attachmentId, studentId, studentUserId });
    return attachmentId;
  }

  async function createApplication(
    label: string,
    status: "UNDER_REVIEW" | "APPROVED" | "CLAIMED",
    organization: string,
    claimedBySupervisorId?: string,
  ): Promise<string> {
    const studentUserId = await createUser(`application-student-${label}`);
    const studentId = randomUUID();
    studentIds.push(studentId);
    await prisma.studentProfile.create({
      data: {
        id: studentId,
        userId: studentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `DASH-${run}-${randomUUID().slice(0, 8).toUpperCase()}`,
      },
    });
    const applicationId = randomUUID();
    applicationIds.push(applicationId);
    const reviewed = status !== "UNDER_REVIEW";
    await prisma.attachmentApplication.create({
      data: {
        id: applicationId,
        studentId,
        organizationId: organization,
        createdById: studentUserId,
        status,
        reviewedById: reviewed ? proposerUserId : null,
        reviewedAt: reviewed ? new Date() : null,
        claimedBySupervisorId: status === "CLAIMED" ? claimedBySupervisorId : null,
        claimedAt: status === "CLAIMED" ? new Date() : null,
      },
    });
    return applicationId;
  }

  async function createWeeklyLog(
    attachmentId: string,
    periodNumber: number,
    status: "DRAFT" | "SUBMITTED" | "NEEDS_REVISION",
    savedAt?: Date,
  ): Promise<string> {
    const id = randomUUID();
    weeklyLogIds.push(id);
    await prisma.weeklyLog.create({
      data: {
        id,
        attachmentId,
        periodNumber,
        activities: status === "DRAFT" ? "" : "Dashboard integration activity.",
        status,
        reviewedById: status === "NEEDS_REVISION" ? proposerUserId : null,
        revisionComment: status === "NEEDS_REVISION" ? "Please add detail." : null,
        versions:
          savedAt === undefined
            ? undefined
            : {
                create: {
                  versionNumber: 1,
                  activities: "Dashboard integration activity.",
                  savedAt,
                },
              },
      },
    });
    return id;
  }

  async function createVisit(attachmentId: string): Promise<string> {
    const id = randomUUID();
    visitIds.push(id);
    await prisma.supervisionVisit.create({
      data: {
        id,
        attachmentId,
        universitySupervisorId: universitySupervisorUserId,
        visitDate: new Date(),
        summary: "Dashboard test visit",
        observations: "Observation",
        recommendations: "Recommendation",
      },
    });
    return id;
  }

  async function utcToday(): Promise<Date> {
    const rows = await prisma.$queryRaw<{ day: string }[]>`
      SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day`;
    const day = rows[0]?.day;
    if (!day) throw new Error("Database UTC date query returned no result.");
    return new Date(`${day}T00:00:00.000Z`);
  }

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: connectionString! }) });
    await prisma.$connect();

    proposerUserId = await createUser("proposer");
    const organizationSupervisorUserIdValue = await createUser("organization-supervisor");
    organizationSupervisorUserId = organizationSupervisorUserIdValue;
    organizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: `Dashboard test organization ${run}`,
        status: "ACTIVE",
        proposedByUserId: proposerUserId,
        approvedByUserId: proposerUserId,
        approvedAt: new Date(),
      },
    });
    organizationSupervisorId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: {
        id: organizationSupervisorId,
        userId: organizationSupervisorUserId,
        organizationId,
      },
    });
    const colleagueSupervisorUserId = await createUser("organization-supervisor-colleague");
    colleagueOrganizationSupervisorId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: {
        id: colleagueOrganizationSupervisorId,
        userId: colleagueSupervisorUserId,
        organizationId,
      },
    });
    const secondOrganizationSupervisorUserId = await createUser("organization-supervisor-two");
    secondOrganizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: secondOrganizationId,
        name: `Dashboard test organization two ${run}`,
        status: "ACTIVE",
        proposedByUserId: proposerUserId,
        approvedByUserId: proposerUserId,
        approvedAt: new Date(),
      },
    });
    secondOrganizationSupervisorId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: {
        id: secondOrganizationSupervisorId,
        userId: secondOrganizationSupervisorUserId,
        organizationId: secondOrganizationId,
      },
    });
    universitySupervisorUserId = await createUser("university-supervisor");
    universitySupervisorId = randomUUID();
    await prisma.universitySupervisorProfile.create({
      data: { id: universitySupervisorId, userId: universitySupervisorUserId },
    });
    const secondUniversitySupervisorUserId = await createUser("university-supervisor-two");
    secondUniversitySupervisorId = randomUUID();
    await prisma.universitySupervisorProfile.create({
      data: { id: secondUniversitySupervisorId, userId: secondUniversitySupervisorUserId },
    });

    const today = await utcToday();
    await createUnassignedAttachment("overdue", addDays(today, -1));
    await createUnassignedAttachment("today", today);
    await createUnassignedAttachment("seven-days", addDays(today, 7));
    await createUnassignedAttachment("eight-days", addDays(today, 8));
    await prisma.attachment.update({
      where: { id: fixtures.get("eight-days")!.attachmentId },
      data: { universitySupervisorId },
    });
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await prisma.weeklyLogVersion.deleteMany({ where: { weeklyLogId: { in: weeklyLogIds } } });
    await prisma.weeklyLog.deleteMany({ where: { id: { in: weeklyLogIds } } });
    await prisma.supervisionVisit.deleteMany({ where: { id: { in: visitIds } } });
    await prisma.terminationRecord.deleteMany({ where: { id: { in: terminationRecordIds } } });
    await prisma.terminationReasonCategory.deleteMany({ where: { id: { in: terminationCategoryIds } } });
    await prisma.emailOutbox.deleteMany({ where: { id: { in: outboxIds } } });
    await prisma.finalEvaluation.updateMany({
      where: { id: { in: finalEvaluationIds } },
      data: { supersededByFinalEvaluationId: null },
    });
    await prisma.finalEvaluation.deleteMany({ where: { id: { in: finalEvaluationIds } } });
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
    await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds } } });
    await prisma.documentTypeConfig.deleteMany({ where: { id: { in: documentTypeIds } } });
    await prisma.studentProfile.deleteMany({ where: { id: { in: studentIds } } });
    if (universitySupervisorId) {
      await prisma.universitySupervisorProfile.deleteMany({
        where: { id: { in: [universitySupervisorId, secondUniversitySupervisorId] } },
      });
    }
    if (organizationSupervisorId) {
      await prisma.organizationSupervisorProfile.deleteMany({
        where: {
          id: { in: [organizationSupervisorId, colleagueOrganizationSupervisorId, secondOrganizationSupervisorId] },
        },
      });
    }
    if (organizationId) {
      await prisma.organization.deleteMany({ where: { id: { in: [organizationId, secondOrganizationId] } } });
    }
    if (userIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  }, 60_000);

  it("uses the database UTC date, includes overdue CONFIRMED rows, and applies the configurable window", async () => {
    const today = await utcToday();
    const repo = new PrismaDashboardRepository();
    const service = new DashboardService({
      repo,
      runTx: prismaTxRunner(prisma, { maxWait: 30_000, timeout: 60_000 }),
      startingSoonDays: 7,
    });

    const sevenDayView = await service.admin(actor);
    const soonIds = sevenDayView.startingSoonWithoutUniversitySupervisor.items.map((item) => item.id);
    expect(soonIds).toEqual(expect.arrayContaining(attachmentIds.slice(0, 3)));
    expect(soonIds).not.toContain(attachmentIds[3]);

    const overdueFixture = fixtures.get("overdue")!;
    const studentView = await service.student({
      userId: overdueFixture.studentUserId,
      status: "ACTIVE",
      roles: new Set(["STUDENT"]),
      profileIds: { student: overdueFixture.studentId, organizationSupervisor: [] },
    });
    expect(studentView.currentAttachment).toMatchObject({
      id: overdueFixture.attachmentId,
      status: "CONFIRMED",
    });

    const organizationView = await service.organization({
      userId: organizationSupervisorUserId,
      status: "ACTIVE",
      roles: new Set(["ORGANIZATION_SUPERVISOR"]),
      profileIds: {
        organizationSupervisor: [{ profileId: organizationSupervisorId, organizationId }],
      },
    });
    expect(organizationView.assignedAttachments.items.map((item) => item.attachmentId)).toEqual(
      expect.arrayContaining(attachmentIds),
    );

    const universityView = await service.university({
      userId: universitySupervisorUserId,
      status: "ACTIVE",
      roles: new Set(["UNIVERSITY_SUPERVISOR"]),
      profileIds: {
        universitySupervisor: universitySupervisorId,
        organizationSupervisor: [],
      },
    });
    expect(universityView.assignedAttachments.items.map((item) => item.attachmentId)).toContain(
      fixtures.get("eight-days")!.attachmentId,
    );

    const zeroDayView = await new DashboardService({
      repo,
      runTx: prismaTxRunner(prisma, { maxWait: 30_000, timeout: 60_000 }),
      startingSoonDays: 0,
    }).admin(actor);
    const zeroDayIds = zeroDayView.startingSoonWithoutUniversitySupervisor.items.map((item) => item.id);
    expect(zeroDayIds).toEqual(expect.arrayContaining(attachmentIds.slice(0, 2)));
    expect(zeroDayIds).not.toContain(attachmentIds[2]);
    expect(zeroDayIds).not.toContain(attachmentIds[3]);
    expect(today.toISOString()).toMatch(/T00:00:00\.000Z$/);
  });

  it("isolates student data and matches missing, late, revision, visit, and checklist state", async () => {
    const today = await utcToday();
    const startDate = addDays(today, -45);
    const endDate = addDays(today, 21);
    const attachmentId = await createUnassignedAttachment("student-isolation-a", startDate, {
      status: "ACTIVE",
      universitySupervisorId,
      endDate,
    });
    const student = fixtures.get("student-isolation-a")!;
    await createWeeklyLog(attachmentId, 1, "NEEDS_REVISION", addDays(today, -1));
    await createVisit(attachmentId);

    for (const [category, code] of [
      ["APPLICATION_SUPPORTING", `DASH_FORM_${run}`],
      ["ATTACHMENT_PERIOD", `DASH_REPORT_${run}`],
    ] as const) {
      const id = randomUUID();
      documentTypeIds.push(id);
      await prisma.documentTypeConfig.create({
        data: { id, category, code, name: code, isRequired: true, isActive: true, createdByUserId: proposerUserId },
      });
    }

    const repo = new PrismaDashboardRepository();
    const service = new DashboardService({
      repo,
      runTx: prismaTxRunner(prisma, { maxWait: 30_000, timeout: 60_000 }),
      startingSoonDays: 7,
    });
    const studentActor: ActorContext = {
      userId: student.studentUserId,
      status: "ACTIVE",
      roles: new Set(["STUDENT"]),
      profileIds: { student: student.studentId, organizationSupervisor: [] },
    };
    const beforeOtherStudent = await service.student(studentActor);

    expect(beforeOtherStudent.latePeriods.items.map((period) => period.periodNumber)).toContain(1);
    expect(beforeOtherStudent.missingPeriods.items.map((period) => period.periodNumber)).not.toContain(1);
    expect(beforeOtherStudent.missingPeriods.items.length).toBeGreaterThan(0);
    expect(beforeOtherStudent.missingPeriods.items.every((period) => period.deadline < today)).toBe(true);
    expect(beforeOtherStudent.logsNeedingRevision.items).toHaveLength(1);
    expect(beforeOtherStudent.logsNeedingRevision.items.map((item) => item.attachmentId)).toContain(attachmentId);
    expect(beforeOtherStudent.visitsAwaitingAcknowledgement.count).toBe(1);
    expect(beforeOtherStudent.incompleteRequiredDocuments.items.map((item) => item.typeCode)).toEqual(
      expect.arrayContaining([`DASH_FORM_${run}`, `DASH_REPORT_${run}`]),
    );

    const otherAttachmentId = await createUnassignedAttachment("student-isolation-b", startDate, {
      status: "ACTIVE",
      universitySupervisorId: secondUniversitySupervisorId,
      endDate,
    });
    const otherStudent = fixtures.get("student-isolation-b")!;
    await createWeeklyLog(otherAttachmentId, 1, "NEEDS_REVISION", addDays(today, -1));
    await createVisit(otherAttachmentId);

    expect(await service.student(studentActor)).toEqual(beforeOtherStudent);
  }, 60_000);

  it("exposes a final evaluation only while its current version is finalized", async () => {
    const today = await utcToday();
    const attachmentId = await createUnassignedAttachment("final-evaluation-privacy", addDays(today, -30), {
      status: "COMPLETION_PENDING",
      universitySupervisorId,
      endDate: addDays(today, -1),
    });
    const student = fixtures.get("final-evaluation-privacy")!;
    const studentActor: ActorContext = {
      userId: student.studentUserId,
      status: "ACTIVE",
      roles: new Set(["STUDENT"]),
      profileIds: { student: student.studentId, organizationSupervisor: [] },
    };
    const service = new DashboardService({
      repo: new PrismaDashboardRepository(),
      runTx: prismaTxRunner(prisma, { maxWait: 30_000, timeout: 60_000 }),
      startingSoonDays: 7,
    });
    const draftId = randomUUID();
    finalEvaluationIds.push(draftId);
    await prisma.finalEvaluation.create({
      data: {
        id: draftId,
        attachmentId,
        universitySupervisorId: universitySupervisorUserId,
        status: "DRAFT",
      },
    });
    expect((await service.student(studentActor)).finalEvaluationAvailable).toBe(false);

    await prisma.finalEvaluation.update({
      where: { id: draftId },
      data: {
        status: "FINALIZED",
        overallScore: 80,
        outcome: "SATISFACTORY",
        finalizedAt: new Date(),
      },
    });
    await prisma.attachment.update({
      where: { id: attachmentId },
      data: { status: "COMPLETED", outcome: "SATISFACTORY" },
    });
    expect((await service.student(studentActor)).finalEvaluationAvailable).toBe(true);

    const reopenedDraftId = randomUUID();
    finalEvaluationIds.push(reopenedDraftId);
    await prisma.finalEvaluation.update({
      where: { id: draftId },
      data: { supersededAt: new Date() },
    });
    await prisma.finalEvaluation.create({
      data: {
        id: reopenedDraftId,
        attachmentId,
        universitySupervisorId: universitySupervisorUserId,
        status: "DRAFT",
      },
    });
    await prisma.finalEvaluation.update({
      where: { id: draftId },
      data: { supersededByFinalEvaluationId: reopenedDraftId },
    });
    await prisma.attachment.update({
      where: { id: attachmentId },
      data: { status: "COMPLETION_PENDING", outcome: null },
    });
    expect((await service.student(studentActor)).finalEvaluationAvailable).toBe(false);
  }, 60_000);

  it("scopes University Supervisor and Organization Supervisor queues to their assignments", async () => {
    const today = await utcToday();
    const startDate = addDays(today, -50);
    const endDate = addDays(today, -1);
    const universityOneAttachment = await createUnassignedAttachment("university-one", startDate, {
      status: "ACTIVE",
      universitySupervisorId,
      endDate,
    });
    const universityTwoAttachment = await createUnassignedAttachment("university-two", startDate, {
      status: "ACTIVE",
      universitySupervisorId: secondUniversitySupervisorId,
      endDate,
    });
    const universityOneLog = await createWeeklyLog(universityOneAttachment, 1, "SUBMITTED", addDays(today, -3));
    const universityTwoLog = await createWeeklyLog(universityTwoAttachment, 1, "SUBMITTED", addDays(today, -3));
    const draftLogId = await createWeeklyLog(universityOneAttachment, 2, "DRAFT");
    const completionOne = await createUnassignedAttachment("completion-one", startDate, {
      status: "COMPLETION_PENDING",
      universitySupervisorId,
      endDate,
    });
    const completionTwo = await createUnassignedAttachment("completion-two", startDate, {
      status: "COMPLETION_PENDING",
      universitySupervisorId: secondUniversitySupervisorId,
      endDate,
    });

    const repo = new PrismaDashboardRepository();
    const service = new DashboardService({
      repo,
      runTx: prismaTxRunner(prisma, { maxWait: 30_000, timeout: 60_000 }),
      startingSoonDays: 7,
    });
    const universityActor: ActorContext = {
      userId: universitySupervisorUserId,
      status: "ACTIVE",
      roles: new Set(["UNIVERSITY_SUPERVISOR"]),
      profileIds: { universitySupervisor: universitySupervisorId, organizationSupervisor: [] },
    };
    const universityView = await service.university(universityActor);
    expect(universityView.assignedAttachments.items.map((item) => item.attachmentId)).toContain(universityOneAttachment);
    expect(universityView.assignedAttachments.items.map((item) => item.attachmentId)).not.toContain(universityTwoAttachment);
    expect(universityView.logsAwaitingReview.items.map((item) => item.logId)).toContain(universityOneLog);
    expect(universityView.logsAwaitingReview.items.map((item) => item.logId)).not.toContain(universityTwoLog);
    expect(universityView.logsAwaitingReview.items.map((item) => item.logId)).not.toContain(draftLogId);
    expect(universityView.completionPendingAwaitingFinalEvaluation.items.map((item) => item.attachmentId)).toContain(
      completionOne,
    );
    expect(universityView.completionPendingAwaitingFinalEvaluation.items.map((item) => item.attachmentId)).not.toContain(
      completionTwo,
    );

    const organizationOneApplication = await createApplication("organization-approved-one", "APPROVED", organizationId);
    const organizationTwoApplication = await createApplication(
      "organization-approved-two",
      "APPROVED",
      secondOrganizationId,
    );
    const ownClaim = await createApplication("organization-claim-own", "CLAIMED", organizationId, organizationSupervisorId);
    const colleagueClaim = await createApplication(
      "organization-claim-colleague",
      "CLAIMED",
      organizationId,
      colleagueOrganizationSupervisorId,
    );
    const otherOrganizationClaim = await createApplication(
      "organization-claim-other",
      "CLAIMED",
      secondOrganizationId,
      secondOrganizationSupervisorId,
    );
    const assignedOne = await createUnassignedAttachment("organization-assigned-one", startDate, {
      organizationId,
      organizationSupervisorId,
      status: "ACTIVE",
      endDate,
    });
    const assignedTwo = await createUnassignedAttachment("organization-assigned-two", startDate, {
      organizationId: secondOrganizationId,
      organizationSupervisorId: secondOrganizationSupervisorId,
      status: "ACTIVE",
      endDate,
    });
    const assignedOneLog = await createWeeklyLog(assignedOne, 1, "SUBMITTED", addDays(today, -3));
    const assignedTwoLog = await createWeeklyLog(assignedTwo, 1, "SUBMITTED", addDays(today, -3));
    const organizationActor: ActorContext = {
      userId: organizationSupervisorUserId,
      status: "ACTIVE",
      roles: new Set(["ORGANIZATION_SUPERVISOR"]),
      profileIds: { organizationSupervisor: [{ profileId: organizationSupervisorId, organizationId }] },
    };
    const organizationView = await service.organization(organizationActor);
    expect(organizationView.approvedApplicationsToClaim.items.map((item) => item.id)).toContain(
      organizationOneApplication,
    );
    expect(organizationView.approvedApplicationsToClaim.items.map((item) => item.id)).not.toContain(
      organizationTwoApplication,
    );
    expect(organizationView.claimedApplicationsAwaitingDecision.items.map((item) => item.id)).toContain(ownClaim);
    expect(organizationView.claimedApplicationsAwaitingDecision.items.map((item) => item.id)).not.toEqual(
      expect.arrayContaining([colleagueClaim, otherOrganizationClaim]),
    );
    expect(organizationView.assignedAttachments.items.map((item) => item.attachmentId)).toContain(assignedOne);
    expect(organizationView.assignedAttachments.items.map((item) => item.attachmentId)).not.toContain(assignedTwo);
    expect(organizationView.submittedLogsNotVerified.items.map((item) => item.id)).toContain(assignedOneLog);
    expect(organizationView.submittedLogsNotVerified.items.map((item) => item.id)).not.toContain(assignedTwoLog);

    await prisma.attachment.update({
      where: { id: universityOneAttachment },
      data: { universitySupervisorId: secondUniversitySupervisorId },
    });
    expect(
      (await service.university(universityActor)).assignedAttachments.items.map((item) => item.attachmentId),
    ).not.toContain(universityOneAttachment);
  }, 60_000);

  it("reports exact Admin count deltas for review, blocked starts, clearance, outbox, and statuses", async () => {
    const today = await utcToday();
    const repo = new PrismaDashboardRepository();
    const service = new DashboardService({
      repo,
      runTx: prismaTxRunner(prisma, { maxWait: 30_000, timeout: 60_000 }),
      startingSoonDays: 7,
    });
    const before = await service.admin(actor);
    await createApplication("admin-review", "UNDER_REVIEW", organizationId);
    await createApplication("admin-unclaimed", "APPROVED", organizationId);
    await createUnassignedAttachment("admin-no-supervisor", today, {
      status: "CONFIRMED",
      universitySupervisorId: null,
    });
    await createUnassignedAttachment("admin-inactive-student", today, {
      status: "CONFIRMED",
      universitySupervisorId,
      studentStatus: "DEACTIVATED",
    });

    const terminatedAttachment = await createUnassignedAttachment("admin-clearance", addDays(today, -30), {
      status: "ENDED_EARLY",
      universitySupervisorId,
      endDate: addDays(today, -1),
    });
    const categoryId = randomUUID();
    terminationCategoryIds.push(categoryId);
    await prisma.terminationReasonCategory.create({
      data: {
        id: categoryId,
        code: `DASH_CLEAR_${run}`,
        name: "Dashboard clearance fixture",
        requiresAdminClearanceForReapplication: true,
        createdByUserId: proposerUserId,
      },
    });
    const terminationId = randomUUID();
    terminationRecordIds.push(terminationId);
    await prisma.terminationRecord.create({
      data: {
        id: terminationId,
        attachmentId: terminatedAttachment,
        reasonCategoryId: categoryId,
        initiatedByUserId: proposerUserId,
        initiatedByType: "UNIVERSITY",
        reasonDescription: "Dashboard integration fixture.",
      },
    });

    const outboxId = randomUUID();
    outboxIds.push(outboxId);
    await prisma.emailOutbox.create({
      data: {
        id: outboxId,
        toEmail: `dashboard-it-${run}@example.test`,
        templateType: "DASHBOARD_INTEGRATION",
        status: "FAILED",
        attempts: 4,
        idempotencyKey: `dashboard-integration-${run}`,
      },
    });

    const after = await service.admin(actor);
    expect(after.applicationsAwaitingReview.count - before.applicationsAwaitingReview.count).toBe(1);
    expect(after.approvedApplicationsUnclaimed.count - before.approvedApplicationsUnclaimed.count).toBe(1);
    expect(
      after.blockedFromStarting.noUniversitySupervisor.count - before.blockedFromStarting.noUniversitySupervisor.count,
    ).toBe(1);
    expect(after.blockedFromStarting.inactiveStudent.count - before.blockedFromStarting.inactiveStudent.count).toBe(1);
    expect(
      after.startingSoonWithoutUniversitySupervisor.count - before.startingSoonWithoutUniversitySupervisor.count,
    ).toBe(1);
    expect(after.terminationsAwaitingClearance.count - before.terminationsAwaitingClearance.count).toBe(1);
    expect(after.failedOutbox.count - before.failedOutbox.count).toBe(1);
    expect(after.attachmentsByStatus.CONFIRMED - before.attachmentsByStatus.CONFIRMED).toBe(2);
    expect(after.attachmentsByStatus.ENDED_EARLY - before.attachmentsByStatus.ENDED_EARLY).toBe(1);
    expect(after.blockedFromStarting.noUniversitySupervisor.items.map((item) => item.id)).toContain(
      fixtures.get("admin-no-supervisor")!.attachmentId,
    );
    expect(after.blockedFromStarting.inactiveStudent.items.map((item) => item.id)).toContain(
      fixtures.get("admin-inactive-student")!.attachmentId,
    );
    expect(after.terminationsAwaitingClearance.items.map((item) => item.attachmentId)).toContain(terminatedAttachment);
    expect(after.failedOutbox.items.map((item) => item.id)).toContain(outboxId);
  }, 60_000);

  it("keeps the Admin attention count exact beyond the 200-attachment scan cap", async () => {
    const today = await utcToday();
    const repo = new PrismaDashboardRepository();
    const service = new DashboardService({
      repo,
      runTx: prismaTxRunner(prisma, { maxWait: 30_000, timeout: 60_000 }),
      startingSoonDays: 7,
    });
    const before = await service.admin(actor);
    const count = 201;
    const rows = Array.from({ length: count }, () => ({
      userId: randomUUID(),
      studentId: randomUUID(),
      applicationId: randomUUID(),
      attachmentId: randomUUID(),
    }));
    userIds.push(...rows.map((row) => row.userId));
    studentIds.push(...rows.map((row) => row.studentId));
    applicationIds.push(...rows.map((row) => row.applicationId));
    attachmentIds.push(...rows.map((row) => row.attachmentId));

    await prisma.user.createMany({
      data: rows.map((row) => ({
        id: row.userId,
        email: `dashboard-it-${run}-cap-${row.userId}@example.test`,
        passwordHash: "integration-hash",
        name: `Dashboard cap ${row.userId}`,
        status: "ACTIVE",
      })),
    });
    await prisma.studentProfile.createMany({
      data: rows.map((row) => ({
        id: row.studentId,
        userId: row.userId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `DASH-${run}-${row.studentId.slice(0, 8).toUpperCase()}`,
      })),
    });
    await prisma.attachmentApplication.createMany({
      data: rows.map((row) => ({
        id: row.applicationId,
        studentId: row.studentId,
        organizationId,
        status: "ACCEPTED",
        createdById: row.userId,
        reviewedById: proposerUserId,
        reviewedAt: new Date(),
        claimedBySupervisorId: organizationSupervisorId,
        claimedAt: new Date(),
      })),
    });
    await prisma.attachment.createMany({
      data: rows.map((row) => ({
        id: row.attachmentId,
        applicationId: row.applicationId,
        studentId: row.studentId,
        organizationId,
        organizationSupervisorId,
        status: "ACTIVE",
        startDate: addDays(today, -200),
        endDate: addDays(today, -100),
        reportingPeriodLengthDays: 7,
      })),
    });

    const dashboard = await service.admin(actor);
    expect(dashboard.studentsRequiringAttention.count - before.studentsRequiringAttention.count).toBe(count);
    expect(dashboard.studentsRequiringAttention.items).toHaveLength(20);
    expect(dashboard.studentsRequiringAttention.scannedAttachments).toBe(200);
    expect(dashboard.studentsRequiringAttention.truncated).toBe(true);
    expect(new Set(dashboard.studentsRequiringAttention.items.map((item) => item.student.registrationNumber)).size).toBe(
      dashboard.studentsRequiringAttention.items.length,
    );
  }, 120_000);
});
