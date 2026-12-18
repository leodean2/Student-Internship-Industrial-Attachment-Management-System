import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { NOTIFICATION_EVENTS } from "../../src/modules/notification/notification.catalogue";
import { NotificationInboxService } from "../../src/modules/notification/notification-inbox.service";
import { PrismaNotificationRepository } from "../../src/modules/notification/notification.repository";
import { NotificationService } from "../../src/modules/notification/notification.service";
import { PrismaTerminationRepository } from "../../src/modules/attachment-termination/termination.repository";
import { TerminationService } from "../../src/modules/attachment-termination/termination.service";
import { PrismaWeeklyLogOrgRepository } from "../../src/modules/weekly-log/weekly-log-org.repository";
import { WeeklyLogOrgService } from "../../src/modules/weekly-log/weekly-log-org.service";
import { encodeQueueCursor } from "../../src/modules/weekly-log/weekly-log-review.cursor";
import { PrismaWeeklyLogReviewRepository } from "../../src/modules/weekly-log/weekly-log-review.repository";
import { WeeklyLogReviewService } from "../../src/modules/weekly-log/weekly-log-review.service";
import { PrismaWeeklyLogRepository } from "../../src/modules/weekly-log/weekly-log.repository";
import { WeeklyLogService } from "../../src/modules/weekly-log/weekly-log.service";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_NOTIFICATION_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);

class FailingNotificationRepository extends PrismaNotificationRepository {
  override async insertMany(): Promise<number> {
    throw new Error("injected notification failure");
  }
}

describe.skipIf(!connectionString || !enabled || !disposable)("notifications on PostgreSQL", () => {
  let prisma: PrismaClient;
  let organizationId: string;
  let orgProfileId: string;
  let orgUserId: string;
  let adminId: string;
  const userIds: string[] = [];
  const studentIds: string[] = [];
  const uniIds: string[] = [];
  const applicationIds: string[] = [];
  const attachmentIds: string[] = [];
  const categoryIds: string[] = [];

  const runTx = () => prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 });
  const repo = () => new PrismaNotificationRepository();
  const notifier = (r: PrismaNotificationRepository = repo()) => new NotificationService({ repo: r });
  const inbox = () => new NotificationInboxService({ repo: repo(), runTx: runTx() });
  const audit = () => new PrismaAuditRepository();
  const terminations = () =>
    new TerminationService({
      repo: new PrismaTerminationRepository(),
      audit: audit(),
      notifications: notifier(),
      runTx: runTx(),
    });
  const students = (n = notifier()) =>
    new WeeklyLogService({
      repo: new PrismaWeeklyLogRepository(),
      audit: audit(),
      notifications: n,
      runTx: runTx(),
    });
  const reviewers = (n = notifier()) =>
    new WeeklyLogReviewService({
      repo: new PrismaWeeklyLogReviewRepository(),
      audit: audit(),
      notifications: n,
      runTx: runTx(),
    });
  const orgs = (n = notifier()) =>
    new WeeklyLogOrgService({
      repo: new PrismaWeeklyLogOrgRepository(),
      audit: audit(),
      notifications: n,
      runTx: runTx(),
    });

  const actor = (userId: string, role: string, profileIds: object = {}) =>
    ({
      userId,
      status: "ACTIVE",
      roles: new Set([role]),
      profileIds: { organizationSupervisor: [], ...profileIds },
    }) as unknown as ActorContext;

  async function createUser(label: string, options: { status?: "ACTIVE" | "DEACTIVATED"; admin?: boolean } = {}) {
    const id = randomUUID();
    userIds.push(id);
    await prisma.user.create({
      data: {
        id,
        email: `notif-${run}-${label}-${id}@example.test`,
        passwordHash: "integration-hash",
        name: `Notification ${label}`,
        status: options.status ?? "ACTIVE",
        ...(options.admin ? { roles: { create: [{ role: "ADMIN" as const }] } } : {}),
      },
    });
    return id;
  }

  async function createOrgSupervisor(organization: string, status: "ACTIVE" | "DEACTIVATED" = "ACTIVE") {
    const userId = await createUser("org-supervisor", { status });
    await prisma.organizationSupervisorProfile.create({
      data: { id: randomUUID(), userId, organizationId: organization },
    });
    return userId;
  }

  async function createFixture() {
    const uniUserId = await createUser("university");
    const uniProfileId = randomUUID();
    uniIds.push(uniProfileId);
    await prisma.universitySupervisorProfile.create({ data: { id: uniProfileId, userId: uniUserId } });
    const studentUserId = await createUser("student");
    const studentId = randomUUID();
    studentIds.push(studentId);
    await prisma.studentProfile.create({
      data: {
        id: studentId,
        userId: studentUserId,
        registrationDepartmentCode: "CIT",
        registrationNumber: `CIT-${run}-${randomUUID().slice(0, 8).toUpperCase()}`,
      },
    });
    const applicationId = randomUUID();
    const id = randomUUID();
    applicationIds.push(applicationId);
    attachmentIds.push(id);
    await prisma.attachmentApplication.create({
      data: {
        id: applicationId,
        studentId,
        organizationId,
        createdById: studentUserId,
        status: "ACCEPTED",
        reviewedById: adminId,
        reviewedAt: new Date(),
        claimedBySupervisorId: orgProfileId,
        claimedAt: new Date(),
      },
    });
    const today = new Date(new Date().toISOString().slice(0, 10));
    await prisma.attachment.create({
      data: {
        id,
        applicationId,
        studentId,
        organizationId,
        organizationSupervisorId: orgProfileId,
        universitySupervisorId: uniProfileId,
        status: "ACTIVE",
        startDate: new Date(today.getTime() - 30 * 86_400_000),
        endDate: new Date(today.getTime() + 60 * 86_400_000),
        reportingPeriodLengthDays: 7,
      },
    });
    return {
      id,
      studentUserId,
      uniUserId,
      student: actor(studentUserId, "STUDENT", { student: studentId }),
      uni: actor(uniUserId, "UNIVERSITY_SUPERVISOR", { universitySupervisor: uniProfileId }),
      org: actor(orgUserId, "ORGANIZATION_SUPERVISOR", {
        organizationSupervisor: [{ profileId: orgProfileId, organizationId }],
      }),
    };
  }

  const rowsFor = (userId: string) =>
    prisma.notification.findMany({ where: { recipientUserId: userId }, orderBy: { createdAt: "asc" } });

  async function cleanup() {
    if (!prisma) return;
    const logs = await prisma.weeklyLog.findMany({
      where: { attachmentId: { in: attachmentIds } },
      select: { id: true },
    });
    const logIds = logs.map((log) => log.id);
    await prisma.notification.deleteMany({ where: { recipientUserId: { in: userIds } } });
    await prisma.terminationRecord.deleteMany({ where: { attachmentId: { in: attachmentIds } } });
    await prisma.auditLog.deleteMany({
      where: { OR: [{ targetId: { in: logIds } }, { actorUserId: { in: userIds } }] },
    });
    await prisma.weeklyLogVersion.deleteMany({ where: { weeklyLogId: { in: logIds } } });
    await prisma.weeklyLog.deleteMany({ where: { id: { in: logIds } } });
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds.splice(0) } } });
    await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds.splice(0) } } });
    await prisma.terminationReasonCategory.deleteMany({ where: { id: { in: categoryIds.splice(0) } } });
    await prisma.universitySupervisorProfile.deleteMany({ where: { id: { in: uniIds.splice(0) } } });
    await prisma.organizationSupervisorProfile.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.studentProfile.deleteMany({ where: { id: { in: studentIds.splice(0) } } });
    await prisma.organization.deleteMany({ where: { proposedByUserId: { in: userIds } } });
    await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  }

  beforeAll(async () => {
    if (!connectionString) return;
    if (process.env.NEON_BRANCH !== "test") throw new Error("Refusing unless NEON_BRANCH=test.");
    const target = new URL(connectionString);
    if (decodeURIComponent(target.pathname.slice(1)) !== "test_db" || target.hostname.includes("-pooler")) {
      throw new Error("Refusing to run outside direct test_db.");
    }
    target.searchParams.set("application_name", `notification-${run}`);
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
    adminId = await createUser("admin", { admin: true });
    organizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: `Notification ${run}`,
        status: "ACTIVE",
        proposedByUserId: adminId,
        approvedByUserId: adminId,
        approvedAt: new Date(),
      },
    });
    orgUserId = await createUser("organization");
    orgProfileId = randomUUID();
    await prisma.organizationSupervisorProfile.create({
      data: { id: orgProfileId, userId: orgUserId, organizationId },
    });
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await cleanup();
    await prisma.$disconnect();
  }, 60_000);

  it("writes catalogue text only to active recipients and never to the actor", async () => {
    const active = await createUser("active");
    const inactive = await createUser("inactive", { status: "DEACTIVATED" });
    const actorId = await createUser("actor");
    const entityId = randomUUID();
    const written = await runTx()((tx) =>
      notifier().emit(tx, "WEEKLY_LOG_REVIEWED", {
        recipientUserIds: [active, inactive, actorId],
        actorUserId: actorId,
        entityId,
      }),
    );
    expect(written).toBe(1);
    const [row] = await rowsFor(active);
    expect(row).toMatchObject({
      type: "WEEKLY_LOG_REVIEWED",
      title: NOTIFICATION_EVENTS.WEEKLY_LOG_REVIEWED.title,
      message: NOTIFICATION_EVENTS.WEEKLY_LOG_REVIEWED.message,
      relatedEntityType: "WeeklyLog",
      relatedEntityId: entityId,
      readAt: null,
    });
    expect(await rowsFor(inactive)).toHaveLength(0);
    expect(await rowsFor(actorId)).toHaveLength(0);
  });

  it("deduplicates repeated intervention events per attachment and recipient", async () => {
    const attachmentA = randomUUID();
    const attachmentB = randomUUID();
    const emit = (entityId: string) =>
      runTx()((tx) =>
        notifier().emit(tx, "ATTACHMENT_BLOCKED_NO_SUPERVISOR", {
          recipientUserIds: [adminId],
          entityId,
          dedupeKey: entityId,
        }),
      );
    await emit(attachmentA);
    await emit(attachmentA);
    await emit(attachmentB);
    expect((await rowsFor(adminId)).map((row) => row.relatedEntityId).sort()).toEqual(
      [attachmentA, attachmentB].sort(),
    );
  });

  it("finds only active supervisors of the given organization", async () => {
    const second = await createOrgSupervisor(organizationId);
    await createOrgSupervisor(organizationId, "DEACTIVATED");
    const otherOrganizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: otherOrganizationId,
        name: `Notification other ${run}`,
        status: "ACTIVE",
        proposedByUserId: adminId,
        approvedByUserId: adminId,
        approvedAt: new Date(),
      },
    });
    await createOrgSupervisor(otherOrganizationId);

    const found = await runTx()((tx) => notifier().organizationSupervisorUserIds(tx, organizationId));
    expect(found.sort()).toEqual([orgUserId, second].sort());
  });

  it("notifies the other parties of a termination, asks Admins for clearance once, and notifies the student on grant", async () => {
    const fixture = await createFixture();
    const category = await prisma.terminationReasonCategory.create({
      data: {
        id: randomUUID(),
        code: `NOTIF_${run}_CLEARANCE`,
        name: "Notification clearance",
        requiresAdminClearanceForReapplication: true,
      },
    });
    categoryIds.push(category.id);

    await terminations().terminate(fixture.student, {
      attachmentId: fixture.id,
      reasonCategoryId: category.id,
      reasonDescription: "The placement is no longer workable",
    });
    expect((await rowsFor(fixture.uniUserId)).map((row) => row.type)).toEqual(["ATTACHMENT_TERMINATED"]);
    expect((await rowsFor(orgUserId)).map((row) => row.type)).toEqual(["ATTACHMENT_TERMINATED"]);
    expect(await rowsFor(fixture.studentUserId)).toHaveLength(0);
    expect((await rowsFor(adminId)).map((row) => row.type)).toEqual(["ATTACHMENT_CLEARANCE_REQUIRED"]);
    expect(JSON.stringify(await rowsFor(fixture.uniUserId))).not.toContain("workable");

    await terminations().grantClearance(actor(adminId, "ADMIN"), fixture.id);
    expect((await rowsFor(fixture.studentUserId)).map((row) => row.type)).toEqual(["ATTACHMENT_CLEARANCE_GRANTED"]);
    expect((await rowsFor(adminId)).map((row) => row.type)).toEqual(["ATTACHMENT_CLEARANCE_REQUIRED"]);
  });

  it("pages notifications that share a timestamp without repeats or gaps, and filters unread", async () => {
    const userId = await createUser("paging");
    const me = actor(userId, "STUDENT");
    await runTx()(async (tx) => {
      for (let index = 0; index < 3; index += 1) {
        await notifier().emit(tx, "WEEKLY_LOG_REVIEWED", { recipientUserIds: [userId], entityId: randomUUID() });
      }
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const [item] = await inbox().list(me, { limit: 1, cursor });
      seen.push(item!.id);
      cursor = encodeQueueCursor(item!.createdAt, item!.id);
    }
    expect(new Set(seen).size).toBe(3);
    expect(await inbox().list(me, { limit: 5, cursor })).toHaveLength(0);

    await inbox().markRead(me, seen[0]!);
    expect(await inbox().list(me, { limit: 10, unread: true })).toHaveLength(2);
    expect(await inbox().unreadCount(me)).toEqual({ count: 2 });
  });

  it("marks notifications read once, hides other users' ones and marks all", async () => {
    const userId = await createUser("reader");
    const otherId = await createUser("other-reader");
    const me = actor(userId, "STUDENT");
    await runTx()(async (tx) => {
      await notifier().emit(tx, "WEEKLY_LOG_REVIEWED", { recipientUserIds: [userId], entityId: randomUUID() });
      await notifier().emit(tx, "WEEKLY_LOG_REVIEWED", { recipientUserIds: [userId], entityId: randomUUID() });
    });
    const [first] = await rowsFor(userId);
    const results = await Promise.allSettled([inbox().markRead(me, first!.id), inbox().markRead(me, first!.id)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    const readAt = (await prisma.notification.findUniqueOrThrow({ where: { id: first!.id } })).readAt;
    expect(readAt).not.toBeNull();
    await inbox().markRead(me, first!.id);
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: first!.id } })).readAt).toEqual(readAt);

    await expect(inbox().markRead(actor(otherId, "STUDENT"), first!.id)).rejects.toThrow(/not found/i);
    await expect(inbox().markAllRead(me)).resolves.toEqual({ updated: 1 });
    expect(await inbox().unreadCount(me)).toEqual({ count: 0 });
  });

  it("rolls back the workflow action when the notification write fails", async () => {
    const fixture = await createFixture();
    await students().saveDraft(fixture.student, fixture.id, 1, {
      activities: "Configured the office network and documented it.",
      skillsLearned: null,
      challenges: null,
      reflection: null,
    });
    await expect(
      students(notifier(new FailingNotificationRepository())).submit(fixture.student, fixture.id, 1),
    ).rejects.toThrow("injected notification failure");
    const log = await prisma.weeklyLog.findFirstOrThrow({
      where: { attachmentId: fixture.id },
      include: { versions: true },
    });
    expect(log).toMatchObject({ status: "DRAFT", versions: [] });
    expect(await prisma.auditLog.count({ where: { targetId: log.id, action: "WEEKLY_LOG_SUBMITTED" } })).toBe(0);
    expect(await rowsFor(fixture.uniUserId)).toHaveLength(0);
  });

  it("notifies the right people through the weekly log workflow without leaking content", async () => {
    const fixture = await createFixture();
    await students().saveDraft(fixture.student, fixture.id, 1, {
      activities: "Configured the office network and documented it.",
      skillsLearned: null,
      challenges: null,
      reflection: null,
    });
    await students().submit(fixture.student, fixture.id, 1);
    const log = await prisma.weeklyLog.findFirstOrThrow({ where: { attachmentId: fixture.id } });

    expect(await rowsFor(fixture.studentUserId)).toHaveLength(0);
    expect(await rowsFor(fixture.uniUserId)).toEqual([
      expect.objectContaining({ type: "WEEKLY_LOG_SUBMITTED", relatedEntityType: "WeeklyLog", relatedEntityId: log.id }),
    ]);

    await orgs().verify(fixture.org, fixture.id, 1, 1);
    await reviewers().review(fixture.uni, fixture.id, 1, { decision: "NEEDS_REVISION", comment: "secret-revision-comment-xyz" });

    const studentRows = await rowsFor(fixture.studentUserId);
    expect(studentRows.map((row) => row.type)).toEqual(["WEEKLY_LOG_ORG_VERIFIED", "WEEKLY_LOG_REVISION_REQUESTED"]);
    expect(JSON.stringify(studentRows)).not.toContain("secret-revision-comment-xyz");
    expect(await rowsFor(orgUserId)).toHaveLength(0);
  });

  it("enforces the paired entity CHECK and the dedupe unique index", async () => {
    const userId = await createUser("constraints");
    await expect(
      prisma.$executeRaw`
        INSERT INTO notifications ("id", "recipientUserId", "type", "title", "message", "relatedEntityType")
        VALUES (gen_random_uuid()::text, ${userId}, 'T', 'T', 'M', 'Attachment')`,
    ).rejects.toThrow(/ck_notification_related_paired/);
    const insert = () =>
      prisma.$executeRaw`
        INSERT INTO notifications ("id", "recipientUserId", "type", "title", "message", "dedupeKey")
        VALUES (gen_random_uuid()::text, ${userId}, 'T', 'T', 'M', 'same-key')`;
    await insert();
    await expect(insert()).rejects.toThrow(/uq_notification_dedupe/);
  });
}, 180_000);
