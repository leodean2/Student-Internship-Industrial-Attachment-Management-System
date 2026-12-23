import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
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
  let universitySupervisorUserId: string;
  let universitySupervisorId: string;
  const userIds: string[] = [];
  const studentIds: string[] = [];
  const applicationIds: string[] = [];
  const attachmentIds: string[] = [];
  const fixtures = new Map<string, { attachmentId: string; studentId: string; studentUserId: string }>();

  const actor: ActorContext = {
    userId: "dashboard-admin",
    status: "ACTIVE",
    roles: new Set(["ADMIN"]),
    profileIds: { organizationSupervisor: [] },
  };

  const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);

  async function createUser(label: string): Promise<string> {
    const id = randomUUID();
    userIds.push(id);
    await prisma.user.create({
      data: {
        id,
        email: `dashboard-it-${run}-${label}-${id}@example.test`,
        passwordHash: "integration-hash",
        name: `Dashboard ${label}`,
        status: "ACTIVE",
      },
    });
    return id;
  }

  async function createUnassignedAttachment(label: string, startDate: Date): Promise<string> {
    const studentUserId = await createUser(`student-${label}`);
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
        organizationId,
        createdById: studentUserId,
        status: "ACCEPTED",
        reviewedById: proposerUserId,
        reviewedAt: new Date(),
        claimedBySupervisorId: organizationSupervisorId,
        claimedAt: new Date(),
      },
    });
    await prisma.attachment.create({
      data: {
        id: attachmentId,
        applicationId,
        studentId,
        organizationId,
        organizationSupervisorId,
        status: "CONFIRMED",
        startDate,
        endDate: addDays(startDate, 21),
        reportingPeriodLengthDays: 7,
      },
    });
    fixtures.set(label, { attachmentId, studentId, studentUserId });
    return attachmentId;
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
    universitySupervisorUserId = await createUser("university-supervisor");
    universitySupervisorId = randomUUID();
    await prisma.universitySupervisorProfile.create({
      data: { id: universitySupervisorId, userId: universitySupervisorUserId },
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
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
    await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds } } });
    await prisma.studentProfile.deleteMany({ where: { id: { in: studentIds } } });
    if (universitySupervisorId) {
      await prisma.universitySupervisorProfile.deleteMany({ where: { id: universitySupervisorId } });
    }
    if (organizationSupervisorId) {
      await prisma.organizationSupervisorProfile.deleteMany({ where: { id: organizationSupervisorId } });
    }
    if (organizationId) await prisma.organization.deleteMany({ where: { id: organizationId } });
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
});
