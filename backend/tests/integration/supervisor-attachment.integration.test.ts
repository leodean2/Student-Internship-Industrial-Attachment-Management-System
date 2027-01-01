import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaSupervisorAttachmentRepository } from "../../src/modules/supervisor-attachment/supervisor-attachment.repository";
import { SupervisorAttachmentService } from "../../src/modules/supervisor-attachment/supervisor-attachment.service";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_SUPERVISOR_ATTACHMENT_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const applicationName = `supervisor-attachment-${run}`;

describe.skipIf(!connectionString || !enabled || !disposable)("supervisor attachments on PostgreSQL", () => {
  let prisma: PrismaClient;
  let adminUserId: string;
  let organizationId: string | undefined;
  let organizationSupervisorProfileId: string;
  const userIds: string[] = [];
  const studentProfileIds: string[] = [];
  const universitySupervisorProfileIds: string[] = [];
  const applicationIds: string[] = [];
  const attachmentIds: string[] = [];

  const service = () =>
    new SupervisorAttachmentService({
      repo: new PrismaSupervisorAttachmentRepository(),
      runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
    });

  const actor = (userId: string, roles: string[], profileIds: object = {}) =>
    ({
      userId,
      status: "ACTIVE",
      roles: new Set(roles),
      profileIds: { organizationSupervisor: [], ...profileIds },
    }) as unknown as ActorContext;

  async function createUser(label: string) {
    const id = randomUUID();
    userIds.push(id);
    await prisma.user.create({
      data: {
        id,
        email: `supervisor-attachment-${run}-${label}-${id}@example.test`,
        passwordHash: "integration-hash",
        name: `Attachment ${label}`,
        status: "ACTIVE",
      },
    });
    return id;
  }

  async function createSupervisor(label: string) {
    const userId = await createUser(label);
    const profileId = randomUUID();
    universitySupervisorProfileIds.push(profileId);
    await prisma.universitySupervisorProfile.create({ data: { id: profileId, userId } });
    return { userId, profileId };
  }

  async function createAttachment(input: {
    studentUserId: string;
    studentProfileId: string;
    universitySupervisorId: string;
    label: string;
    organizationSupervisorProfileId?: string;
  }) {
    if (!organizationId) throw new Error("The integration organization has not been created.");
    const currentOrganizationId = organizationId;
    const applicationId = randomUUID();
    const attachmentId = randomUUID();
    applicationIds.push(applicationId);
    attachmentIds.push(attachmentId);
    await prisma.attachmentApplication.create({
      data: {
        id: applicationId,
        studentId: input.studentProfileId,
        organizationId: currentOrganizationId,
        createdById: input.studentUserId,
        status: "ACCEPTED",
        reviewedById: adminUserId,
        reviewedAt: new Date(),
        claimedBySupervisorId: input.organizationSupervisorProfileId ?? organizationSupervisorProfileId,
        claimedAt: new Date(),
      },
    });
    await prisma.attachment.create({
      data: {
        id: attachmentId,
        applicationId,
        studentId: input.studentProfileId,
        organizationId: currentOrganizationId,
        organizationSupervisorId: input.organizationSupervisorProfileId ?? organizationSupervisorProfileId,
        universitySupervisorId: input.universitySupervisorId,
        status: "ACTIVE",
        startDate: new Date("2026-12-01T00:00:00.000Z"),
        endDate: new Date("2027-02-28T00:00:00.000Z"),
        reportingPeriodLengthDays: 7,
      },
    });
    return { id: attachmentId, label: input.label };
  }

  async function cleanup() {
    if (!prisma) return;
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds.splice(0) } } });
    await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds.splice(0) } } });
    await prisma.universitySupervisorProfile.deleteMany({
      where: { id: { in: universitySupervisorProfileIds.splice(0) } },
    });
    await prisma.organizationSupervisorProfile.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.studentProfile.deleteMany({ where: { id: { in: studentProfileIds.splice(0) } } });
    if (organizationId) {
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      organizationId = undefined;
    }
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
    adminUserId = await createUser("admin");
    organizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: `Supervisor Attachment ${run}`,
        status: "ACTIVE",
        proposedByUserId: adminUserId,
        approvedByUserId: adminUserId,
        approvedAt: new Date(),
      },
    });
    const organizationUserId = await createUser("organization");
    organizationSupervisorProfileId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: {
        id: organizationSupervisorProfileId,
        userId: organizationUserId,
        organizationId,
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await cleanup();
    await prisma.$disconnect();
  }, 60_000);

  it("shows only assigned attachments and never the supervisor's own student attachment", async () => {
    const primary = await createSupervisor("primary");
    const other = await createSupervisor("other");
    const ownStudentProfileId = randomUUID();
    studentProfileIds.push(ownStudentProfileId);
    await prisma.studentProfile.create({
      data: {
        id: ownStudentProfileId,
        userId: primary.userId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-SELF`,
      },
    });
    const ownAttachment = await createAttachment({
      studentUserId: primary.userId,
      studentProfileId: ownStudentProfileId,
      universitySupervisorId: primary.profileId,
      label: "own",
    });

    const studentUserId = await createUser("student");
    const studentProfileId = randomUUID();
    studentProfileIds.push(studentProfileId);
    await prisma.studentProfile.create({
      data: {
        id: studentProfileId,
        userId: studentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-OTHER`,
      },
    });
    const assignedAttachment = await createAttachment({
      studentUserId,
      studentProfileId,
      universitySupervisorId: primary.profileId,
      label: "assigned",
    });
    const otherStudentUserId = await createUser("other-student");
    const otherStudentProfileId = randomUUID();
    studentProfileIds.push(otherStudentProfileId);
    await prisma.studentProfile.create({
      data: {
        id: otherStudentProfileId,
        userId: otherStudentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-OTHER-SUPERVISOR`,
      },
    });
    const otherSupervisorAttachment = await createAttachment({
      studentUserId: otherStudentUserId,
      studentProfileId: otherStudentProfileId,
      universitySupervisorId: other.profileId,
      label: "other-supervisor",
    });

    const primaryActor = actor(primary.userId, ["UNIVERSITY_SUPERVISOR", "STUDENT"], {
      universitySupervisor: primary.profileId,
      student: ownStudentProfileId,
    });
    const otherActor = actor(other.userId, ["UNIVERSITY_SUPERVISOR"], {
      universitySupervisor: other.profileId,
    });

    expect((await service().listMine(primaryActor, { limit: 20 })).map((row) => row.id)).toEqual([
      assignedAttachment.id,
    ]);
    expect((await service().listMine(otherActor, { limit: 20 })).map((row) => row.id)).toEqual([
      otherSupervisorAttachment.id,
    ]);
    await expect(service().getMine(primaryActor, otherSupervisorAttachment.id)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service().getMine(primaryActor, ownAttachment.id)).rejects.toMatchObject({ status: 404 });
    await expect(service().getMine(otherActor, assignedAttachment.id)).rejects.toMatchObject({ status: 404 });
  });

  it("scopes Organization Supervisors to their affiliations and hides their own student attachment", async () => {
    if (!organizationId) throw new Error("The integration organization has not been created.");
    const currentOrganizationId = organizationId;
    const university = await createSupervisor("organization-test-university");
    const primaryUserId = await createUser("organization-primary");
    const primaryProfileId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: { id: primaryProfileId, userId: primaryUserId, organizationId: currentOrganizationId },
    });
    const colleagueUserId = await createUser("organization-colleague");
    const colleagueProfileId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: { id: colleagueProfileId, userId: colleagueUserId, organizationId: currentOrganizationId },
    });

    const ownStudentProfileId = randomUUID();
    studentProfileIds.push(ownStudentProfileId);
    await prisma.studentProfile.create({
      data: {
        id: ownStudentProfileId,
        userId: primaryUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-ORG-SELF`,
      },
    });
    const ownAttachment = await createAttachment({
      studentUserId: primaryUserId,
      studentProfileId: ownStudentProfileId,
      universitySupervisorId: university.profileId,
      organizationSupervisorProfileId: primaryProfileId,
      label: "organization-own",
    });

    const studentUserId = await createUser("organization-student");
    const studentProfileId = randomUUID();
    studentProfileIds.push(studentProfileId);
    await prisma.studentProfile.create({
      data: {
        id: studentProfileId,
        userId: studentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-ORG-STUDENT`,
      },
    });
    const assignedAttachment = await createAttachment({
      studentUserId,
      studentProfileId,
      universitySupervisorId: university.profileId,
      organizationSupervisorProfileId: primaryProfileId,
      label: "organization-assigned",
    });
    const colleagueStudentUserId = await createUser("organization-colleague-student");
    const colleagueStudentProfileId = randomUUID();
    studentProfileIds.push(colleagueStudentProfileId);
    await prisma.studentProfile.create({
      data: {
        id: colleagueStudentProfileId,
        userId: colleagueStudentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-ORG-COLLEAGUE`,
      },
    });
    const colleagueAttachment = await createAttachment({
      studentUserId: colleagueStudentUserId,
      studentProfileId: colleagueStudentProfileId,
      universitySupervisorId: university.profileId,
      organizationSupervisorProfileId: colleagueProfileId,
      label: "organization-colleague",
    });

    const primaryActor = actor(primaryUserId, ["ORGANIZATION_SUPERVISOR", "STUDENT"], {
      student: ownStudentProfileId,
      organizationSupervisor: [{ profileId: primaryProfileId, organizationId: currentOrganizationId }],
    });
    const colleagueActor = actor(colleagueUserId, ["ORGANIZATION_SUPERVISOR"], {
      organizationSupervisor: [{ profileId: colleagueProfileId, organizationId: currentOrganizationId }],
    });

    expect((await service().listMine(primaryActor, { limit: 20 }, "organization")).map((row) => row.id))
      .toEqual([assignedAttachment.id]);
    expect((await service().listMine(colleagueActor, { limit: 20 }, "organization")).map((row) => row.id))
      .toEqual([colleagueAttachment.id]);
    await expect(service().getMine(primaryActor, ownAttachment.id, "organization")).rejects.toMatchObject({
      status: 404,
    });
    await expect(service().getMine(primaryActor, colleagueAttachment.id, "organization")).rejects.toMatchObject({
      status: 404,
    });
  });
}, 180_000);
