import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../src/infrastructure/logger";
import { prismaTxRunner, type Tx } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditRepository } from "../../src/modules/audit/audit.repository";
import { ATTACHMENT_LIFECYCLE_JOB_NAME } from "../../src/modules/attachment-lifecycle/lifecycle.job-name";
import {
  PrismaAttachmentLifecycleRepository,
  type AttachmentLifecycleRepository,
} from "../../src/modules/attachment-lifecycle/lifecycle.repository";
import { AttachmentLifecycleService } from "../../src/modules/attachment-lifecycle/lifecycle.service";
import { PrismaNotificationRepository } from "../../src/modules/notification/notification.repository";
import { NotificationService, type NotificationEmitter } from "../../src/modules/notification/notification.service";
import { SYSTEM_USER_ID } from "../../src/shared/system-user";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_ATTACHMENT_LIFECYCLE_INTEGRATION === "true";
const disposableConfirmed = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const emailPrefix = `attachment-lifecycle-it-${run}-`;

describe.skipIf(!connectionString || !enabled || !disposableConfirmed)(
  "attachment lifecycle on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    const userIds: string[] = [];
    const studentIds: string[] = [];
    const organizationIds: string[] = [];
    const organizationSupervisorIds: string[] = [];
    const universitySupervisorIds: string[] = [];
    const applicationIds: string[] = [];
    const attachmentIds: string[] = [];
    const jobRunIds: string[] = [];
    let organizationId: string;
    let organizationSupervisorId: string;
    let administratorId: string;
    const logger = createLogger("silent");

    class TrackingRepository extends PrismaAttachmentLifecycleRepository {
      override async startJobRun(tx: Tx): Promise<string> {
        const id = await super.startJobRun(tx);
        jobRunIds.push(id);
        return id;
      }
    }

    function makeService(
      repo: AttachmentLifecycleRepository = new TrackingRepository(),
      audit: Pick<AuditRepository, "record"> = new PrismaAuditRepository(),
      notifications: NotificationEmitter = createTestNotificationEmitter().emitter,
    ) {
      return new AttachmentLifecycleService({
        repo,
        audit,
        runTx: prismaTxRunner(prisma, { maxWait: 10_000, timeout: 30_000 }),
        logger,
        notifications,
      });
    }

    async function createUser(label: string, status: "ACTIVE" | "DEACTIVATED" = "ACTIVE"): Promise<string> {
      const id = randomUUID();
      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          email: `${emailPrefix}${label}-${id}@example.test`,
          passwordHash: "integration-hash",
          name: `Attachment Lifecycle ${label}`,
          status,
        },
      });
      return id;
    }

    async function createStudent(
      label: string,
      status: "ACTIVE" | "DEACTIVATED" = "ACTIVE",
    ): Promise<{ userId: string; studentId: string }> {
      const userId = await createUser(label, status);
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
      return { userId, studentId };
    }

    async function createUniversitySupervisor(label: string): Promise<string> {
      const userId = await createUser(`university-supervisor-${label}`);
      const id = randomUUID();
      universitySupervisorIds.push(id);
      await prisma.universitySupervisorProfile.create({ data: { id, userId } });
      return id;
    }

    async function createAttachment(options: {
      label: string;
      student?: { userId: string; studentId: string };
      studentStatus?: "ACTIVE" | "DEACTIVATED";
      universitySupervisorId?: string | null;
      status?: "CONFIRMED" | "ACTIVE";
      startDate: Date;
      endDate: Date;
    }): Promise<{ id: string; student: { userId: string; studentId: string } }> {
      const student = options.student ?? await createStudent(options.label, options.studentStatus);
      const applicationId = randomUUID();
      const attachmentId = randomUUID();
      applicationIds.push(applicationId);
      attachmentIds.push(attachmentId);
      await prisma.attachmentApplication.create({
        data: {
          id: applicationId,
          studentId: student.studentId,
          organizationId,
          createdById: student.userId,
          status: "ACCEPTED",
          reviewedById: administratorId,
          reviewedAt: new Date(),
          claimedBySupervisorId: organizationSupervisorId,
          claimedAt: new Date(),
        },
      });
      await prisma.attachment.create({
        data: {
          id: attachmentId,
          applicationId,
          studentId: student.studentId,
          organizationId,
          organizationSupervisorId,
          universitySupervisorId: options.universitySupervisorId ?? null,
          status: options.status ?? "CONFIRMED",
          startDate: options.startDate,
          endDate: options.endDate,
          reportingPeriodLengthDays: 7,
        },
      });
      return { id: attachmentId, student };
    }

    async function utcToday(): Promise<{ date: Date; day: string }> {
      const rows = await prisma.$queryRaw<{ day: string }[]>`
        SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day`;
      const day = rows[0]?.day;
      if (!day) throw new Error("Database UTC date query returned no result.");
      return { date: new Date(`${day}T00:00:00.000Z`), day };
    }

    function addDays(date: Date, days: number): Date {
      return new Date(date.getTime() + days * 86_400_000);
    }

    async function createdJobRuns() {
      if (jobRunIds.length === 0) return [];
      return prisma.jobRun.findMany({
        where: { id: { in: jobRunIds } },
        orderBy: { startedAt: "asc" },
      });
    }

    async function cleanupFixtures() {
      if (!prisma) return;
      if (attachmentIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { targetId: { in: attachmentIds } } });
        await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
      }
      if (applicationIds.length > 0) {
        await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds } } });
      }
      if (jobRunIds.length > 0) {
        await prisma.jobRun.deleteMany({ where: { id: { in: jobRunIds } } });
      }
      if (organizationSupervisorIds.length > 0) {
        await prisma.organizationSupervisorProfile.deleteMany({
          where: { id: { in: organizationSupervisorIds.splice(0) } },
        });
      }
      if (universitySupervisorIds.length > 0) {
        await prisma.universitySupervisorProfile.deleteMany({
          where: { id: { in: universitySupervisorIds.splice(0) } },
        });
      }
      if (studentIds.length > 0) {
        await prisma.studentProfile.deleteMany({ where: { id: { in: studentIds.splice(0) } } });
      }
      if (organizationIds.length > 0) {
        await prisma.organization.deleteMany({ where: { id: { in: organizationIds.splice(0) } } });
      }
      if (userIds.length > 0) {
        await prisma.notification.deleteMany({ where: { recipientUserId: { in: userIds } } });
        await prisma.auditLog.deleteMany({ where: { actorUserId: { in: userIds } } });
        await prisma.userRole.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
      }
      applicationIds.splice(0);
      attachmentIds.splice(0);
      jobRunIds.splice(0);
    }

    async function createBaseFixtures() {
      administratorId = await createUser("administrator");
      const organization = await prisma.organization.create({
        data: { name: `Attachment Lifecycle ${run}`, proposedByUserId: administratorId },
      });
      organizationId = organization.id;
      organizationIds.push(organizationId);
      const orgSupervisorUserId = await createUser("organization-supervisor");
      organizationSupervisorId = randomUUID();
      organizationSupervisorIds.push(organizationSupervisorId);
      await prisma.organizationSupervisorProfile.create({
        data: { id: organizationSupervisorId, userId: orgSupervisorUserId, organizationId },
      });
    }

    beforeAll(async () => {
      if (!connectionString) return;
      if (!enabled || !disposableConfirmed) {
        throw new Error("Set RUN_ATTACHMENT_LIFECYCLE_INTEGRATION=true and OUTBOX_TEST_DB_DISPOSABLE=true.");
      }
      if (process.env.NEON_BRANCH !== "test") {
        throw new Error("Refusing attachment lifecycle integration tests unless NEON_BRANCH=test.");
      }
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db") {
        throw new Error("Refusing to run attachment lifecycle integration tests outside test_db.");
      }
      if (target.hostname.includes("-pooler")) {
        throw new Error("Use a direct TEST_DATABASE_URL for attachment lifecycle integration tests.");
      }
      target.searchParams.set("application_name", `attachment-lifecycle-${run}`);
      prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString(), max: 8 }) });
      await prisma.$connect();
      if (!(await prisma.user.findUnique({ where: { id: SYSTEM_USER_ID }, select: { id: true } }))) {
        throw new Error("The disposable integration database is missing the seeded SYSTEM user.");
      }
    }, 60_000);

    beforeEach(async () => {
      await cleanupFixtures();
      await createBaseFixtures();
    }, 60_000);

    afterAll(async () => {
      if (!prisma) return;
      await cleanupFixtures();
      await prisma.$disconnect();
    }, 60_000);

    it("uses UTC date boundaries, reports blocked attachments, and leaves dry-runs unrecorded", async () => {
      const { date: today } = await utcToday();
      const supervisorId = await createUniversitySupervisor("boundaries");
      const activatesToday = await createAttachment({
        label: "starts-today",
        universitySupervisorId: supervisorId,
        startDate: today,
        endDate: addDays(today, 30),
      });
      const noSupervisor = await createAttachment({
        label: "no-supervisor",
        startDate: addDays(today, -1),
        endDate: addDays(today, 30),
      });
      const inactiveStudent = await createAttachment({
        label: "inactive-student",
        studentStatus: "DEACTIVATED",
        universitySupervisorId: supervisorId,
        startDate: addDays(today, -1),
        endDate: addDays(today, 30),
      });
      const endsToday = await createAttachment({
        label: "ends-today",
        universitySupervisorId: supervisorId,
        status: "ACTIVE",
        startDate: addDays(today, -30),
        endDate: today,
      });
      const endedYesterday = await createAttachment({
        label: "ended-yesterday",
        universitySupervisorId: supervisorId,
        status: "ACTIVE",
        startDate: addDays(today, -30),
        endDate: addDays(today, -1),
      });
      const startsTomorrow = await createAttachment({
        label: "starts-tomorrow",
        universitySupervisorId: supervisorId,
        startDate: addDays(today, 1),
        endDate: addDays(today, 31),
      });

      const service = makeService();
      const preview = await service.preview();
      expect(preview).toMatchObject({
        wouldActivate: 1,
        wouldCompletionPending: 1,
        blockedNoSupervisor: { count: 1, sampleIds: [noSupervisor.id] },
        blockedStudentInactive: { count: 1, sampleIds: [inactiveStudent.id] },
        truncated: false,
      });
      expect(await createdJobRuns()).toHaveLength(0);

      const result = await service.run();
      expect(result).toMatchObject({
        activated: 1,
        completionPending: 1,
        blockedNoSupervisor: 1,
        blockedStudentInactive: 1,
        itemsProcessed: 2,
        itemsFailed: 0,
        status: "SUCCESS",
      });
      const statuses = await prisma.attachment.findMany({
        where: { id: { in: [activatesToday.id, noSupervisor.id, inactiveStudent.id, endsToday.id, endedYesterday.id, startsTomorrow.id] } },
        select: { id: true, status: true },
      });
      expect(Object.fromEntries(statuses.map(({ id, status }) => [id, status]))).toEqual({
        [activatesToday.id]: "ACTIVE",
        [noSupervisor.id]: "CONFIRMED",
        [inactiveStudent.id]: "CONFIRMED",
        [endsToday.id]: "ACTIVE",
        [endedYesterday.id]: "COMPLETION_PENDING",
        [startsTomorrow.id]: "CONFIRMED",
      });
      const auditEvents = await prisma.auditLog.findMany({
        where: { targetId: { in: [activatesToday.id, endedYesterday.id] } },
        orderBy: { targetId: "asc" },
      });
      expect(auditEvents).toHaveLength(2);
      expect(auditEvents.every((event) => event.actorUserId === SYSTEM_USER_ID)).toBe(true);

      const jobRuns = await createdJobRuns();
      expect(jobRuns).toHaveLength(1);
      expect(jobRuns[0]).toMatchObject({
        jobName: ATTACHMENT_LIFECYCLE_JOB_NAME,
        itemsProcessed: 2,
        itemsFailed: 0,
        status: "SUCCESS",
      });
      expect(jobRuns[0]?.finishedAt).not.toBeNull();
    });

    it("notifies each active administrator once per blocked attachment across repeated job runs", async () => {
      const { date: today } = await utcToday();
      const supervisorId = await createUniversitySupervisor("blocked-notifications");
      const noSupervisor = await createAttachment({
        label: "blocked-notification-no-supervisor",
        startDate: addDays(today, -1),
        endDate: addDays(today, 30),
      });
      const inactiveStudent = await createAttachment({
        label: "blocked-notification-inactive-student",
        studentStatus: "DEACTIVATED",
        universitySupervisorId: supervisorId,
        startDate: addDays(today, -1),
        endDate: addDays(today, 30),
      });
      const adminIds = await Promise.all([
        createUser("blocked-notification-admin-one"),
        createUser("blocked-notification-admin-two"),
      ]);
      const inactiveAdminId = await createUser("blocked-notification-admin-inactive", "DEACTIVATED");
      for (const userId of [...adminIds, inactiveAdminId]) {
        await prisma.userRole.create({ data: { userId, role: "ADMIN" } });
      }

      const notifications = new NotificationService({ repo: new PrismaNotificationRepository() });
      const service = makeService(new TrackingRepository(), new PrismaAuditRepository(), notifications);
      await service.run();
      await service.run();

      const rows = await prisma.notification.findMany({
        where: {
          recipientUserId: { in: [...adminIds, inactiveAdminId] },
          relatedEntityId: { in: [noSupervisor.id, inactiveStudent.id] },
        },
        select: {
          recipientUserId: true,
          type: true,
          relatedEntityType: true,
          relatedEntityId: true,
          dedupeKey: true,
        },
      });
      expect(rows).toHaveLength(4);
      expect(rows.map((row) => [row.recipientUserId, row.type, row.relatedEntityId]).sort()).toEqual(
        [
          [adminIds[0], "ATTACHMENT_BLOCKED_NO_SUPERVISOR", noSupervisor.id],
          [adminIds[1], "ATTACHMENT_BLOCKED_NO_SUPERVISOR", noSupervisor.id],
          [adminIds[0], "ATTACHMENT_BLOCKED_STUDENT_INACTIVE", inactiveStudent.id],
          [adminIds[1], "ATTACHMENT_BLOCKED_STUDENT_INACTIVE", inactiveStudent.id],
        ].sort(),
      );
      expect(rows.every((row) => row.relatedEntityType === "Attachment")).toBe(true);
      expect(rows.map((row) => row.dedupeKey).sort()).toEqual(
        [
          `ATTACHMENT_BLOCKED_NO_SUPERVISOR:${noSupervisor.id}`,
          `ATTACHMENT_BLOCKED_NO_SUPERVISOR:${noSupervisor.id}`,
          `ATTACHMENT_BLOCKED_STUDENT_INACTIVE:${inactiveStudent.id}`,
          `ATTACHMENT_BLOCKED_STUDENT_INACTIVE:${inactiveStudent.id}`,
        ].sort(),
      );
    });

    it("isolates the one-ACTIVE-per-student unique violation and continues the batch", async () => {
      const { date: today } = await utcToday();
      const supervisorId = await createUniversitySupervisor("unique-index");
      const sameStudent = await createStudent("unique-index-student");
      const existingActive = await createAttachment({
        label: "existing-active",
        student: sameStudent,
        universitySupervisorId: supervisorId,
        status: "ACTIVE",
        startDate: addDays(today, -10),
        endDate: addDays(today, 10),
      });
      const violatesIndex = await createAttachment({
        label: "confirmed-conflict",
        student: sameStudent,
        universitySupervisorId: supervisorId,
        startDate: today,
        endDate: addDays(today, 30),
      });
      const continues = await createAttachment({
        label: "continues-after-conflict",
        universitySupervisorId: supervisorId,
        startDate: today,
        endDate: addDays(today, 30),
      });

      const result = await makeService().run();
      expect(result).toMatchObject({
        activated: 1,
        failed: 1,
        itemsProcessed: 2,
        itemsFailed: 1,
        status: "PARTIAL_FAILURE",
      });
      expect(await prisma.attachment.findUnique({ where: { id: existingActive.id } })).toMatchObject({ status: "ACTIVE" });
      expect(await prisma.attachment.findUnique({ where: { id: violatesIndex.id } })).toMatchObject({
        status: "CONFIRMED",
      });
      expect(await prisma.attachment.findUnique({ where: { id: continues.id } })).toMatchObject({ status: "ACTIVE" });
      const jobRuns = await createdJobRuns();
      expect(jobRuns).toHaveLength(1);
      expect(jobRuns[0]).toMatchObject({ itemsProcessed: 2, itemsFailed: 1, status: "PARTIAL_FAILURE" });
      expect(jobRuns[0]?.finishedAt).not.toBeNull();
    });

    it("activates an attachment reassigned after candidate selection while it still has an eligible supervisor", async () => {
      const { date: today } = await utcToday();
      const originalSupervisorId = await createUniversitySupervisor("original");
      const replacementSupervisorId = await createUniversitySupervisor("replacement");
      const attachment = await createAttachment({
        label: "reassignment-race",
        universitySupervisorId: originalSupervisorId,
        startDate: today,
        endDate: addDays(today, 30),
      });
      let signalSelectionLock!: () => void;
      let releaseSelectionLock!: () => void;
      const selectionLockReached = new Promise<void>((resolve) => { signalSelectionLock = resolve; });
      const selectionLockReleased = new Promise<void>((resolve) => { releaseSelectionLock = resolve; });
      class PausingRepository extends TrackingRepository {
        override async lockAttachment(tx: Tx, id: string): Promise<boolean> {
          signalSelectionLock();
          await selectionLockReleased;
          return super.lockAttachment(tx, id);
        }
      }

      const firstRun = makeService(new PausingRepository()).run();
      await selectionLockReached;
      await prisma.attachment.update({
        where: { id: attachment.id },
        data: { universitySupervisorId: replacementSupervisorId },
      });
      releaseSelectionLock();

      const result = await firstRun;
      expect(result).toMatchObject({ activated: 1, skipped: 0, failed: 0, itemsProcessed: 1, status: "SUCCESS" });
      expect(await prisma.attachment.findUnique({ where: { id: attachment.id } })).toMatchObject({ status: "ACTIVE" });
      expect((await createdJobRuns()).every((jobRun) => jobRun.status === "SUCCESS")).toBe(true);
    });

    it("allows only one of two concurrent job runs to activate the same attachment", async () => {
      const { date: today } = await utcToday();
      const supervisorId = await createUniversitySupervisor("concurrent");
      const attachment = await createAttachment({
        label: "concurrent-run",
        universitySupervisorId: supervisorId,
        startDate: today,
        endDate: addDays(today, 30),
      });
      let selections = 0;
      let releaseSelections!: () => void;
      const bothSelected = new Promise<void>((resolve) => { releaseSelections = resolve; });
      class BarrierRepository extends TrackingRepository {
        override async findCandidates(tx: Tx, limit: number) {
          const candidates = await super.findCandidates(tx, limit);
          selections += 1;
          if (selections === 2) releaseSelections();
          await bothSelected;
          return candidates;
        }
      }
      const first = makeService(new BarrierRepository()).run();
      const second = makeService(new BarrierRepository()).run();
      const results = await Promise.all([first, second]);

      expect(results.map((result) => result.activated).sort()).toEqual([0, 1]);
      expect(results.map((result) => result.skipped).sort()).toEqual([0, 1]);
      expect(results.every((result) => result.failed === 0 && result.itemsProcessed === 1)).toBe(true);
      expect(await prisma.attachment.findUnique({ where: { id: attachment.id } })).toMatchObject({ status: "ACTIVE" });
      expect(await prisma.auditLog.count({ where: { targetId: attachment.id, action: "ATTACHMENT_ACTIVATED" } })).toBe(1);
      const jobRuns = await createdJobRuns();
      expect(jobRuns).toHaveLength(2);
      expect(jobRuns.every((jobRun) => (
        jobRun.itemsProcessed === 1 &&
        jobRun.itemsFailed === 0 &&
        jobRun.status === "SUCCESS" &&
        jobRun.finishedAt !== null
      ))).toBe(true);
    });

    it("rolls back only the attachment whose audit write fails", async () => {
      const { date: today } = await utcToday();
      const supervisorId = await createUniversitySupervisor("audit-failure");
      const failedAttachment = await createAttachment({
        label: "audit-failure",
        universitySupervisorId: supervisorId,
        startDate: today,
        endDate: addDays(today, 30),
      });
      const successfulAttachment = await createAttachment({
        label: "audit-success",
        universitySupervisorId: supervisorId,
        startDate: today,
        endDate: addDays(today, 30),
      });
      const audit = new PrismaAuditRepository();
      const failingAudit: Pick<AuditRepository, "record"> = {
        record: async (tx, event) => {
          if (event.targetId === failedAttachment.id) throw new Error("injected audit failure");
          await audit.record(tx, event);
        },
      };

      const result = await makeService(new TrackingRepository(), failingAudit).run();
      expect(result).toMatchObject({
        activated: 1,
        failed: 1,
        itemsProcessed: 2,
        itemsFailed: 1,
        status: "PARTIAL_FAILURE",
      });
      expect(await prisma.attachment.findUnique({ where: { id: failedAttachment.id } })).toMatchObject({
        status: "CONFIRMED",
      });
      expect(await prisma.attachment.findUnique({ where: { id: successfulAttachment.id } })).toMatchObject({
        status: "ACTIVE",
      });
      expect(await prisma.auditLog.count({ where: { targetId: failedAttachment.id } })).toBe(0);
      expect(await prisma.auditLog.findFirst({ where: { targetId: successfulAttachment.id } })).toMatchObject({
        actorUserId: SYSTEM_USER_ID,
        action: "ATTACHMENT_ACTIVATED",
      });
      const jobRuns = await createdJobRuns();
      expect(jobRuns).toHaveLength(1);
      expect(jobRuns[0]).toMatchObject({ itemsProcessed: 2, itemsFailed: 1, status: "PARTIAL_FAILURE" });
    });
  },
);
