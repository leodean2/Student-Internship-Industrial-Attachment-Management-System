import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaSupervisionVisitRepository } from "../../src/modules/supervision-visit/supervision-visit.repository";
import { SupervisionVisitService } from "../../src/modules/supervision-visit/supervision-visit.service";
import { createVisitBodySchema } from "../../src/modules/supervision-visit/supervision-visit.validation";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_SUPERVISION_VISIT_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const applicationName = `supervision-visit-${run}`;

const visitInput = createVisitBodySchema.parse({
  visitDate: "2026-12-09T10:00:00.000Z",
  visitType: "On-site",
  summary: "Discussed progress.",
  observations: "Student completed the assigned work.",
  recommendations: "Continue documenting the work.",
});

const failingAudit: Pick<AuditRepository, "record"> = {
  record: async () => {
    throw new Error("injected audit failure");
  },
};

describe.skipIf(!connectionString || !enabled || !disposable)("supervision visits on PostgreSQL", () => {
  let prisma: PrismaClient;
  let adminId: string;
  let organizationId: string;
  let organizationSupervisorProfileId: string;
  let organizationSupervisorUserId: string;
  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const studentProfileIds: string[] = [];
  const universitySupervisorProfileIds: string[] = [];
  const applicationIds: string[] = [];
  const attachmentIds: string[] = [];
  const visitIds: string[] = [];

  const runTx = () => prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 });
  const service = (audit: Pick<AuditRepository, "record"> = new PrismaAuditRepository()) =>
    new SupervisionVisitService({
      repo: new PrismaSupervisionVisitRepository(),
      audit,
      runTx: runTx(),
      notifications: createTestNotificationEmitter().emitter,
    });

  const actor = (userId: string, role: string, profileIds: object = {}) =>
    ({
      userId,
      status: "ACTIVE",
      roles: new Set([role]),
      profileIds: { organizationSupervisor: [], ...profileIds },
    }) as unknown as ActorContext;

  async function createUser(label: string) {
    const id = randomUUID();
    userIds.push(id);
    await prisma.user.create({
      data: {
        id,
        email: `supervision-visit-${run}-${label}-${id}@example.test`,
        passwordHash: "integration-hash",
        name: `Visit ${label}`,
        status: "ACTIVE",
      },
    });
    return id;
  }

  async function createFixture() {
    const universitySupervisorUserId = await createUser("university");
    const universitySupervisorProfileId = randomUUID();
    universitySupervisorProfileIds.push(universitySupervisorProfileId);
    await prisma.universitySupervisorProfile.create({
      data: { id: universitySupervisorProfileId, userId: universitySupervisorUserId },
    });

    const studentUserId = await createUser("student");
    const studentProfileId = randomUUID();
    studentProfileIds.push(studentProfileId);
    await prisma.studentProfile.create({
      data: {
        id: studentProfileId,
        userId: studentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-${randomUUID().slice(0, 8).toUpperCase()}`,
      },
    });

    const applicationId = randomUUID();
    const attachmentId = randomUUID();
    applicationIds.push(applicationId);
    attachmentIds.push(attachmentId);
    await prisma.attachmentApplication.create({
      data: {
        id: applicationId,
        studentId: studentProfileId,
        organizationId,
        createdById: studentUserId,
        status: "ACCEPTED",
        reviewedById: adminId,
        reviewedAt: new Date(),
        claimedBySupervisorId: organizationSupervisorProfileId,
        claimedAt: new Date(),
      },
    });
    await prisma.attachment.create({
      data: {
        id: attachmentId,
        applicationId,
        studentId: studentProfileId,
        organizationId,
        organizationSupervisorId: organizationSupervisorProfileId,
        universitySupervisorId: universitySupervisorProfileId,
        status: "ACTIVE",
        startDate: new Date("2026-12-01T00:00:00.000Z"),
        endDate: new Date("2027-02-28T00:00:00.000Z"),
        reportingPeriodLengthDays: 7,
      },
    });
    return {
      attachmentId,
      supervisor: actor(universitySupervisorUserId, "UNIVERSITY_SUPERVISOR", {
        universitySupervisor: universitySupervisorProfileId,
      }),
      student: actor(studentUserId, "STUDENT", { student: studentProfileId }),
    };
  }
  type Fixture = Awaited<ReturnType<typeof createFixture>>;

  async function cleanup() {
    if (!prisma) return;
    await prisma.auditLog.deleteMany({
      where: { OR: [{ targetId: { in: visitIds } }, { actorUserId: { in: userIds } }] },
    });
    await prisma.supervisionVisit.deleteMany({ where: { id: { in: visitIds.splice(0) } } });
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds.splice(0) } } });
    await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds.splice(0) } } });
    await prisma.universitySupervisorProfile.deleteMany({
      where: { id: { in: universitySupervisorProfileIds.splice(0) } },
    });
    await prisma.organizationSupervisorProfile.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.studentProfile.deleteMany({ where: { id: { in: studentProfileIds.splice(0) } } });
    await prisma.organization.deleteMany({ where: { id: { in: organizationIds.splice(0) } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  }

  beforeAll(async () => {
    if (!connectionString) return;
    if (process.env.NEON_BRANCH !== "test") throw new Error("Refusing unless NEON_BRANCH=test.");
    const target = new URL(connectionString);
    if (decodeURIComponent(target.pathname.slice(1)) !== "test_db" || target.hostname.includes("-pooler")) {
      throw new Error("Refusing to run outside direct test_db.");
    }
    target.searchParams.set("application_name", applicationName);
    prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: target.toString(),
        max: 10,
        maxLifetimeSeconds: 240,
        idleTimeoutMillis: 30_000,
      }),
    });
    await prisma.$connect();
  }, 60_000);

  beforeEach(async () => {
    await cleanup();
    adminId = await createUser("admin");
    organizationId = randomUUID();
    organizationIds.push(organizationId);
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: `Supervision Visit ${run}`,
        status: "ACTIVE",
        proposedByUserId: adminId,
        approvedByUserId: adminId,
        approvedAt: new Date(),
      },
    });
    organizationSupervisorUserId = await createUser("organization");
    organizationSupervisorProfileId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: {
        id: organizationSupervisorProfileId,
        userId: organizationSupervisorUserId,
        organizationId,
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await cleanup();
    await prisma.$disconnect();
  }, 60_000);

  it("creates and reads visits only for the assigned supervisor and the attachment's student", async () => {
    const fixture = await createFixture();
    const created = await service().create(fixture.supervisor, fixture.attachmentId, visitInput);
    visitIds.push(created.id);
    expect(await service().listForSupervisor(fixture.supervisor, fixture.attachmentId)).toHaveLength(1);
    expect(await service().listForStudent(fixture.student, fixture.attachmentId)).toHaveLength(1);

    const strangerSupervisor = actor(randomUUID(), "UNIVERSITY_SUPERVISOR", {
      universitySupervisor: randomUUID(),
    });
    const strangerStudent = actor(randomUUID(), "STUDENT", { student: randomUUID() });
    await expect(service().listForSupervisor(strangerSupervisor, fixture.attachmentId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service().listForSupervisor(fixture.student, fixture.attachmentId)).rejects.toMatchObject({ status: 404 });
    await expect(service().create(strangerSupervisor, fixture.attachmentId, visitInput)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service().listForStudent(strangerStudent, fixture.attachmentId)).rejects.toMatchObject({ status: 404 });
    await expect(service().acknowledge(strangerStudent, created.id, { comment: null })).rejects.toMatchObject({
      status: 404,
    });
    await expect(service().acknowledge(fixture.supervisor, created.id, { comment: null })).rejects.toMatchObject({
      status: 404,
    });

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { targetId: created.id, action: "SUPERVISION_VISIT_CREATED" },
    });
    expect(JSON.stringify(audit.metadata)).not.toContain("progress");
  });

  it("refuses new visits after attachment closure but keeps historical reads", async () => {
    const fixture = await createFixture();
    const created = await service().create(fixture.supervisor, fixture.attachmentId, visitInput);
    visitIds.push(created.id);
    await prisma.attachment.update({ where: { id: fixture.attachmentId }, data: { status: "COMPLETED" } });

    await expect(service().create(fixture.supervisor, fixture.attachmentId, visitInput)).rejects.toMatchObject({
      status: 409,
    });
    expect(await service().listForSupervisor(fixture.supervisor, fixture.attachmentId)).toHaveLength(1);
  });

  it("allows exactly one concurrent acknowledgement and uses the database clock", async () => {
    const fixture = await createFixture();
    const created = await service().create(fixture.supervisor, fixture.attachmentId, visitInput);
    visitIds.push(created.id);

    const results = await Promise.allSettled([
      service().acknowledge(fixture.student, created.id, { comment: "Confirmed." }),
      service().acknowledge(fixture.student, created.id, { comment: "Confirmed." }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const stored = await prisma.supervisionVisit.findUniqueOrThrow({ where: { id: created.id } });
    const [databaseNow] = await prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    expect(stored.studentAcknowledgedAt).not.toBeNull();
    expect(stored.studentAcknowledgedAt!.getTime()).toBeLessThanOrEqual(databaseNow!.now.getTime());
    expect(stored.studentComment).toBe("Confirmed.");
    expect(
      await prisma.auditLog.count({ where: { targetId: created.id, action: "SUPERVISION_VISIT_ACKNOWLEDGED" } }),
    ).toBe(1);
  });

  it("rolls back visit creation and acknowledgement when audit writes fail", async () => {
    const fixture = await createFixture();
    await expect(service(failingAudit).create(fixture.supervisor, fixture.attachmentId, visitInput)).rejects.toThrow(
      "injected audit failure",
    );
    expect(await prisma.supervisionVisit.count({ where: { attachmentId: fixture.attachmentId } })).toBe(0);

    const created = await service().create(fixture.supervisor, fixture.attachmentId, visitInput);
    visitIds.push(created.id);
    await expect(
      service(failingAudit).acknowledge(fixture.student, created.id, { comment: "Confirmed." }),
    ).rejects.toThrow("injected audit failure");
    const stored = await prisma.supervisionVisit.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.studentAcknowledgedAt).toBeNull();
    expect(
      await prisma.auditLog.count({ where: { targetId: created.id, action: "SUPERVISION_VISIT_ACKNOWLEDGED" } }),
    ).toBe(0);
  });
}, 180_000);
