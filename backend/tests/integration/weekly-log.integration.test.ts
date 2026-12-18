import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaWeeklyLogAdminRepository } from "../../src/modules/weekly-log/weekly-log-admin.repository";
import { WeeklyLogAdminService } from "../../src/modules/weekly-log/weekly-log-admin.service";
import { PrismaWeeklyLogOrgRepository } from "../../src/modules/weekly-log/weekly-log-org.repository";
import { WeeklyLogOrgService } from "../../src/modules/weekly-log/weekly-log-org.service";
import { encodeQueueCursor } from "../../src/modules/weekly-log/weekly-log-review.cursor";
import { PrismaWeeklyLogReviewRepository } from "../../src/modules/weekly-log/weekly-log-review.repository";
import { WeeklyLogReviewService } from "../../src/modules/weekly-log/weekly-log-review.service";
import { PrismaWeeklyLogRepository } from "../../src/modules/weekly-log/weekly-log.repository";
import { WeeklyLogService } from "../../src/modules/weekly-log/weekly-log.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_WEEKLY_LOG_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const applicationName = `weekly-log-${run}`;

const TEXT = "Configured the office network and documented it.";
const content = (activities = TEXT) => ({ activities, skillsLearned: null, challenges: null, reflection: null });
const revision = { decision: "NEEDS_REVISION" as const, comment: "Please add more detail." };
const approve = { decision: "REVIEWED" as const };
const failingAudit: Pick<AuditRepository, "record"> = {
  record: async () => {
    throw new Error("injected audit failure");
  },
};

describe.skipIf(!connectionString || !enabled || !disposable)("weekly logs on PostgreSQL", () => {
  let prisma: PrismaClient;
  let adminId: string;
  let organizationId: string;
  let orgProfileId: string;
  let orgUserId: string;
  const userIds: string[] = [];
  const studentIds: string[] = [];
  const uniIds: string[] = [];
  const applicationIds: string[] = [];
  const attachmentIds: string[] = [];

  const runTx = () => prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 });
  const audit = () => new PrismaAuditRepository();
  const student = (repo = new PrismaWeeklyLogRepository(), log: Pick<AuditRepository, "record"> = audit()) =>
    new WeeklyLogService({ repo, audit: log, runTx: runTx(), notifications: createTestNotificationEmitter().emitter });
  const reviewer = (repo = new PrismaWeeklyLogReviewRepository(), log: Pick<AuditRepository, "record"> = audit()) =>
    new WeeklyLogReviewService({ repo, audit: log, runTx: runTx(), notifications: createTestNotificationEmitter().emitter });
  const org = () => new WeeklyLogOrgService({
    repo: new PrismaWeeklyLogOrgRepository(),
    audit: audit(),
    runTx: runTx(),
    notifications: createTestNotificationEmitter().emitter,
  });
  const adminLogs = () => new WeeklyLogAdminService({ repo: new PrismaWeeklyLogAdminRepository(), runTx: runTx() });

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
        email: `weekly-log-${run}-${label}-${id}@example.test`,
        passwordHash: "integration-hash",
        name: `Weekly ${label}`,
        status: "ACTIVE",
      },
    });
    return id;
  }

  async function createSupervisor() {
    const userId = await createUser("university");
    const profileId = randomUUID();
    uniIds.push(profileId);
    await prisma.universitySupervisorProfile.create({ data: { id: profileId, userId } });
    return actor(userId, "UNIVERSITY_SUPERVISOR", { universitySupervisor: profileId });
  }

  async function createFixture() {
    const supervisor = await createSupervisor();
    const userId = await createUser("student");
    const studentId = randomUUID();
    studentIds.push(studentId);
    await prisma.studentProfile.create({
      data: {
        id: studentId,
        userId,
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
        createdById: userId,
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
        universitySupervisorId: supervisor.profileIds.universitySupervisor!,
        status: "ACTIVE",
        startDate: new Date(today.getTime() - 30 * 86_400_000),
        endDate: new Date(today.getTime() + 60 * 86_400_000),
        reportingPeriodLengthDays: 7,
      },
    });
    return {
      id,
      supervisor,
      student: actor(userId, "STUDENT", { student: studentId }),
      org: actor(orgUserId, "ORGANIZATION_SUPERVISOR", {
        organizationSupervisor: [{ profileId: orgProfileId, organizationId }],
      }),
      admin: actor(adminId, "ADMIN"),
    };
  }
  type Fixture = Awaited<ReturnType<typeof createFixture>>;

  async function submitted(f: Fixture, period = 1) {
    await student().saveDraft(f.student, f.id, period, content());
    await student().submit(f.student, f.id, period);
  }

  const readLog = (attachmentId: string, periodNumber = 1) =>
    prisma.weeklyLog.findUniqueOrThrow({
      where: { attachmentId_periodNumber: { attachmentId, periodNumber } },
      include: { versions: { orderBy: { versionNumber: "asc" } } },
    });

  async function waitForLockWait() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const rows = await prisma.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
           WHERE application_name = ${applicationName} AND state = 'active' AND wait_event_type = 'Lock'
        ) AS waiting`;
      if (rows[0]?.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("No database lock wait was observed.");
  }

  async function race<R extends PrismaWeeklyLogRepository | PrismaWeeklyLogReviewRepository>(
    repo: R,
    first: (held: R) => Promise<unknown>,
    second: () => Promise<unknown>,
  ) {
    let signal!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => { signal = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const original = repo.lockLog.bind(repo);
    repo.lockLog = async (tx: Parameters<typeof repo.lockLog>[0], attachmentId: string, periodNumber: number) => {
      const row = await original(tx, attachmentId, periodNumber);
      signal();
      await gate;
      return row;
    };
    const a = first(repo);
    let b: Promise<unknown> | undefined;
    try {
      await Promise.race([locked, a]);
      b = second();
      b.catch(() => undefined);
      await waitForLockWait();
    } finally {
      release();
    }
    return Promise.allSettled([a, b!]);
  }

  async function cleanup() {
    if (!prisma) return;
    const logs = await prisma.weeklyLog.findMany({
      where: { attachmentId: { in: attachmentIds } },
      select: { id: true },
    });
    const logIds = logs.map((log) => log.id);
    await prisma.auditLog.deleteMany({
      where: { OR: [{ targetId: { in: logIds } }, { actorUserId: { in: userIds } }] },
    });
    await prisma.weeklyLogVersion.deleteMany({ where: { weeklyLogId: { in: logIds } } });
    await prisma.weeklyLog.deleteMany({ where: { id: { in: logIds } } });
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds.splice(0) } } });
    await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds.splice(0) } } });
    await prisma.universitySupervisorProfile.deleteMany({ where: { id: { in: uniIds.splice(0) } } });
    await prisma.organizationSupervisorProfile.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.studentProfile.deleteMany({ where: { id: { in: studentIds.splice(0) } } });
    await prisma.organization.deleteMany({ where: { proposedByUserId: { in: userIds } } });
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
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: `Weekly Log ${run}`,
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

  it("creates one row for two concurrent first saves", async () => {
    const f = await createFixture();
    const save = () => student().saveDraft(f.student, f.id, 1, content());
    const results = await Promise.allSettled([save(), save()]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await prisma.weeklyLog.count({ where: { attachmentId: f.id } })).toBe(1);
    const log = await readLog(f.id);
    expect(await prisma.auditLog.count({ where: { targetId: log.id, action: "WEEKLY_LOG_CREATED" } })).toBe(1);
  });

  it("makes an edit wait for a submit and then refuses it", async () => {
    const f = await createFixture();
    await student().saveDraft(f.student, f.id, 1, content());
    const results = await race(
      new PrismaWeeklyLogRepository(),
      (repo) => student(repo).submit(f.student, f.id, 1),
      () => student().saveDraft(f.student, f.id, 1, content("A late edit that must be refused.")),
    );
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    const log = await readLog(f.id);
    expect(log.activities).toBe(TEXT);
    expect(log.versions.map((v) => v.activities)).toEqual([TEXT]);
  });

  it("creates one version for two submits", async () => {
    const f = await createFixture();
    await student().saveDraft(f.student, f.id, 1, content());
    const results = await race(
      new PrismaWeeklyLogRepository(),
      (repo) => student(repo).submit(f.student, f.id, 1),
      () => student().submit(f.student, f.id, 1),
    );
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect((await readLog(f.id)).versions).toHaveLength(1);
  });

  it("rolls back a submit when the audit write fails", async () => {
    const f = await createFixture();
    await student().saveDraft(f.student, f.id, 1, content());
    await expect(
      student(new PrismaWeeklyLogRepository(), failingAudit).submit(f.student, f.id, 1),
    ).rejects.toThrow("injected audit failure");
    expect(await readLog(f.id)).toMatchObject({ status: "DRAFT", versions: [] });
  });

  it("rolls back a review when the audit write fails", async () => {
    const f = await createFixture();
    await submitted(f);
    await expect(
      reviewer(new PrismaWeeklyLogReviewRepository(), failingAudit).review(f.supervisor, f.id, 1, approve),
    ).rejects.toThrow("injected audit failure");
    expect(await readLog(f.id)).toMatchObject({ status: "SUBMITTED", reviewedById: null });
  });

  it("keeps versions immutable through revision and resubmission", async () => {
    const f = await createFixture();
    await submitted(f);
    await org().verify(f.org, f.id, 1, 1);
    await reviewer().review(f.supervisor, f.id, 1, revision);
    const second = "Revised: added the cabling plan and test results.";
    await student().saveDraft(f.student, f.id, 1, content(second));
    expect((await readLog(f.id)).versions).toHaveLength(1);
    expect((await reviewer().getLog(f.supervisor, f.id, 1)).activities).toBe(TEXT);

    await student().submit(f.student, f.id, 1);
    const log = await readLog(f.id);
    expect(log.versions.map((v) => [v.versionNumber, v.activities])).toEqual([[1, TEXT], [2, second]]);
    expect(log).toMatchObject({
      status: "SUBMITTED",
      reviewedById: null,
      orgVerifiedAt: null,
      orgVerifiedBy: null,
      revisionComment: revision.comment,
    });
    await expect(org().verify(f.org, f.id, 1, 1)).rejects.toThrow(/newer version/);
    const events = await prisma.auditLog.findMany({ where: { targetId: log.id } });
    const metadata = JSON.stringify(events.map((e) => e.metadata));
    expect(metadata).not.toContain("cabling");
    expect(metadata).not.toContain(revision.comment);
  });

  it("lets only one of two review decisions win", async () => {
    const f = await createFixture();
    await submitted(f);
    const results = await race(
      new PrismaWeeklyLogReviewRepository(),
      (repo) => reviewer(repo).review(f.supervisor, f.id, 1, approve),
      () => reviewer().review(f.supervisor, f.id, 1, revision),
    );
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(await readLog(f.id)).toMatchObject({ status: "REVIEWED", revisionComment: null });
  });

  it("refuses a verification that waited behind a revision request", async () => {
    const f = await createFixture();
    await submitted(f);
    const results = await race(
      new PrismaWeeklyLogReviewRepository(),
      (repo) => reviewer(repo).review(f.supervisor, f.id, 1, revision),
      () => org().verify(f.org, f.id, 1, 1),
    );
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(await readLog(f.id)).toMatchObject({ status: "NEEDS_REVISION", orgVerifiedAt: null });
  });

  it("pages the queue correctly after verifying and reviewing the cursor log", async () => {
    const f = await createFixture();
    for (const period of [1, 2, 3]) await submitted(f, period);
    await org().verify(f.org, f.id, 1, 1);
    const first = (await reviewer().awaitingReview(f.supervisor, { limit: 1 }))[0]!;
    expect(first.periodNumber).toBe(1);
    await reviewer().review(f.supervisor, f.id, 1, approve);
    const rest = await reviewer().awaitingReview(f.supervisor, {
      limit: 10,
      cursor: encodeQueueCursor(first.queuedAt, first.logId),
    });
    expect(rest.map((item) => item.periodNumber)).toEqual([2, 3]);
  });

  it("hides drafts and other people's logs from supervisors", async () => {
    const f = await createFixture();
    await student().saveDraft(f.student, f.id, 1, content());
    await expect(reviewer().getLog(f.supervisor, f.id, 1)).rejects.toThrow(/not found/i);
    await expect(org().get(f.org, f.id, 1)).rejects.toThrow(/not found/i);
    await student().submit(f.student, f.id, 1);
    await expect(reviewer().getLog(await createSupervisor(), f.id, 1)).rejects.toThrow(/not found/i);
    const stranger = actor(orgUserId, "ORGANIZATION_SUPERVISOR", {
      organizationSupervisor: [{ profileId: randomUUID(), organizationId }],
    });
    await expect(org().get(stranger, f.id, 1)).rejects.toThrow(/not found/i);
  });

  it("gives Admins draft state but no unsubmitted content, with stable paging", async () => {
    const f = await createFixture();
    await submitted(f, 1);
    await student().saveDraft(f.student, f.id, 2, content("PRIVATE DRAFT TEXT for period two."));
    const detail = await adminLogs().get(f.admin, f.id, 2);
    expect(detail).toMatchObject({ status: "DRAFT", versions: [] });
    expect(JSON.stringify(detail)).not.toContain("PRIVATE");

    const [newest] = await adminLogs().list(f.admin, { limit: 1, attachmentId: f.id });
    expect(newest!.periodNumber).toBe(2);
    const older = await adminLogs().list(f.admin, {
      limit: 10,
      attachmentId: f.id,
      cursor: encodeQueueCursor(newest!.createdAt, newest!.logId),
    });
    expect(older.map((item) => item.periodNumber)).toEqual([1]);
  });

  it("enforces the weekly log CHECK constraints", async () => {
    const f = await createFixture();
    await submitted(f);
    const { id } = await readLog(f.id);
    await expect(prisma.$executeRaw`UPDATE weekly_logs SET status = 'REVIEWED' WHERE id = ${id}`)
      .rejects.toThrow(/ck_weekly_log_reviewer_required/);
    await expect(prisma.$executeRaw`
      UPDATE weekly_logs SET status = 'NEEDS_REVISION', "reviewedById" = ${adminId} WHERE id = ${id}`)
      .rejects.toThrow(/ck_weekly_log_revision_comment/);
    await expect(prisma.$executeRaw`UPDATE weekly_logs SET activities = '' WHERE id = ${id}`)
      .rejects.toThrow(/ck_weekly_log_submitted_content/);
    await expect(prisma.$executeRaw`UPDATE weekly_logs SET "orgVerifiedAt" = now() WHERE id = ${id}`)
      .rejects.toThrow(/ck_weekly_log_org_verification_paired/);
  });
}, 180_000);
