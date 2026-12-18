import { randomUUID } from "node:crypto";
import express, { type RequestHandler } from "express";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prismaTxRunner, type Tx } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { requireRole } from "../../src/modules/auth/auth.middleware";
import { ApplicationAdminService } from "../../src/modules/application/application-admin.service";
import { PrismaApplicationAdminRepository } from "../../src/modules/application/application-admin.repository";
import { ApplicationOrgService } from "../../src/modules/application/application-org.service";
import { PrismaApplicationOrgRepository } from "../../src/modules/application/application-org.repository";
import { ApplicationService } from "../../src/modules/application/application.service";
import { PrismaApplicationRepository } from "../../src/modules/application/application.repository";
import {
  PrismaAttachmentLifecycleRepository,
  type AttachmentLifecycleRepository,
} from "../../src/modules/attachment-lifecycle/lifecycle.repository";
import { AttachmentLifecycleService } from "../../src/modules/attachment-lifecycle/lifecycle.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";
import { AttachmentService } from "../../src/modules/attachment/attachment.service";
import { PrismaAttachmentRepository } from "../../src/modules/attachment/attachment.repository";
import { PrismaReapplicationClearanceGate } from "../../src/modules/attachment-termination/termination.clearance";
import { createTerminationAdminRouter, createTerminationRouter } from "../../src/modules/attachment-termination/termination.routes";
import { PrismaTerminationRepository } from "../../src/modules/attachment-termination/termination.repository";
import { TerminationService } from "../../src/modules/attachment-termination/termination.service";
import { PrismaTerminationReasonRepository } from "../../src/modules/termination-reason/termination-reason.repository";
import { TerminationReasonService } from "../../src/modules/termination-reason/termination-reason.service";
import { errorHandler } from "../../src/shared/http/error-handler";
import { Errors } from "../../src/shared/errors";
import { SYSTEM_USER_ID } from "../../src/shared/system-user";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_ATTACHMENT_TERMINATION_INTEGRATION === "true";
const disposableConfirmed = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const applicationName = `attachment-termination-${run}`;

describe.skipIf(!connectionString || !enabled || !disposableConfirmed)(
  "attachment termination and clearance on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    let adminId: string;
    let admin: ActorContext;
    let organizationId: string;
    let organizationSupervisorId: string;
    let organizationSupervisorUserId: string;
    const userIds: string[] = [];
    const studentIds: string[] = [];
    const organizationIds: string[] = [];
    const organizationSupervisorIds: string[] = [];
    const universitySupervisorIds: string[] = [];
    const applicationIds: string[] = [];
    const attachmentIds: string[] = [];
    const categoryIds: string[] = [];
    const jobRunIds: string[] = [];

    function actor(
      userId: string,
      role: "ADMIN" | "STUDENT" | "ORGANIZATION_SUPERVISOR" | "UNIVERSITY_SUPERVISOR",
      profileIds: { student?: string; universitySupervisor?: string; organizationSupervisor?: { profileId: string; organizationId: string }[] } = {},
    ): ActorContext {
      return {
        userId,
        status: "ACTIVE",
        roles: new Set([role]),
        profileIds: { organizationSupervisor: [], ...profileIds },
      } as ActorContext;
    }

    function makeTerminationService(
      repo = new PrismaTerminationRepository(),
      audit: Pick<AuditRepository, "record"> = new PrismaAuditRepository(),
    ) {
      return new TerminationService({
        repo,
        audit,
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
      });
    }

    function makeLifecycleService(repo = new PrismaAttachmentLifecycleRepository()) {
      const trackedRepo: AttachmentLifecycleRepository = {
        startJobRun: async (tx) => {
          const id = await repo.startJobRun(tx);
          jobRunIds.push(id);
          return id;
        },
        finishJobRun: repo.finishJobRun.bind(repo),
        findCandidates: repo.findCandidates.bind(repo),
        lockAttachment: repo.lockAttachment.bind(repo),
        activate: repo.activate.bind(repo),
        markCompletionPending: repo.markCompletionPending.bind(repo),
      };
      return new AttachmentLifecycleService({
        repo: trackedRepo,
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        notifications: createTestNotificationEmitter().emitter,
      });
    }

    async function createUser(label: string, role?: "STUDENT" | "ORGANIZATION_SUPERVISOR" | "UNIVERSITY_SUPERVISOR") {
      const id = randomUUID();
      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          email: `attachment-termination-${run}-${label}-${id}@example.test`,
          passwordHash: "integration-hash",
          name: `Termination ${label}`,
          status: "ACTIVE",
          ...(role ? { roles: { create: [{ role }] } } : {}),
        },
      });
      return id;
    }

    async function createStudent(label: string) {
      const userId = await createUser(label, "STUDENT");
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
      return { userId, studentId, actor: actor(userId, "STUDENT", { student: studentId }) };
    }

    async function createUniversitySupervisor(label: string) {
      const userId = await createUser(label, "UNIVERSITY_SUPERVISOR");
      const profileId = randomUUID();
      universitySupervisorIds.push(profileId);
      await prisma.universitySupervisorProfile.create({ data: { id: profileId, userId } });
      return {
        userId,
        profileId,
        actor: actor(userId, "UNIVERSITY_SUPERVISOR", { universitySupervisor: profileId }),
      };
    }

    async function createReason(requiresClearance: boolean, label: string) {
      const category = await prisma.terminationReasonCategory.create({
        data: {
          id: randomUUID(),
          code: `IT_${run}_${label.toUpperCase()}`,
          name: `Integration ${label}`,
          requiresAdminClearanceForReapplication: requiresClearance,
        },
      });
      categoryIds.push(category.id);
      return category;
    }

    async function createAttachment(options: {
      label: string;
      student?: Awaited<ReturnType<typeof createStudent>>;
      universitySupervisorId?: string | null;
      organizationSupervisorId?: string;
      status?: "CONFIRMED" | "ACTIVE";
      startDate?: Date;
      endDate?: Date;
    }) {
      const student = options.student ?? await createStudent(options.label);
      const applicationId = randomUUID();
      const attachmentId = randomUUID();
      applicationIds.push(applicationId);
      attachmentIds.push(attachmentId);
      const now = new Date();
      await prisma.attachmentApplication.create({
        data: {
          id: applicationId,
          studentId: student.studentId,
          organizationId,
          createdById: student.userId,
          status: "ACCEPTED",
          reviewedById: adminId,
          reviewedAt: now,
          claimedBySupervisorId: options.organizationSupervisorId ?? organizationSupervisorId,
          claimedAt: now,
        },
      });
      const todayRows = options.startDate ? [] : await prisma.$queryRaw<{ day: string }[]>`
        SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS day`;
      const today = todayRows[0]?.day;
      if (!options.startDate && !today) throw new Error("Database UTC date query returned no result.");
      const startDate = options.startDate ?? new Date(`${today}T00:00:00.000Z`);
      const endDate = options.endDate ?? new Date(startDate.getTime() + 30 * 86_400_000);
      await prisma.attachment.create({
        data: {
          id: attachmentId,
          applicationId,
          studentId: student.studentId,
          organizationId,
          organizationSupervisorId: options.organizationSupervisorId ?? organizationSupervisorId,
          universitySupervisorId: options.universitySupervisorId ?? null,
          status: options.status ?? "ACTIVE",
          startDate,
          endDate,
          reportingPeriodLengthDays: 7,
        },
      });
      return { id: attachmentId, applicationId, student };
    }

    async function createClaimedApplication(label: string, studentId: string) {
      const applicationId = randomUUID();
      applicationIds.push(applicationId);
      await prisma.attachmentApplication.create({
        data: {
          id: applicationId,
          studentId,
          organizationId,
          createdById: adminId,
          status: "CLAIMED",
          reviewedById: adminId,
          reviewedAt: new Date(),
          claimedBySupervisorId: organizationSupervisorId,
          claimedAt: new Date(),
        },
      });
      return applicationId;
    }

    async function waitForLockWait() {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const rows = await prisma.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
             WHERE application_name = ${applicationName}
               AND state = 'active'
               AND wait_event_type = 'Lock'
          ) AS waiting`;
        if (rows[0]?.waiting) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("No database lock wait was observed for the attachment termination race.");
    }

    async function databaseClock(): Promise<Date> {
      const rows = await prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
      const now = rows[0]?.now;
      if (!now) throw new Error("Database clock query returned no result.");
      return now;
    }

    async function cleanupFixtures() {
      if (!prisma) return;
      if (attachmentIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: {
            OR: [
              { targetId: { in: attachmentIds } },
              { targetId: { in: applicationIds } },
              { actorUserId: { in: userIds } },
            ],
          },
        });
        await prisma.terminationRecord.deleteMany({ where: { attachmentId: { in: attachmentIds } } });
        await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds } } });
      }
      if (applicationIds.length > 0) {
        await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds } } });
      }
      if (jobRunIds.length > 0) {
        await prisma.jobRun.deleteMany({ where: { id: { in: jobRunIds.splice(0) } } });
      }
      if (categoryIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { targetId: { in: categoryIds } } });
        await prisma.terminationReasonCategory.deleteMany({ where: { id: { in: categoryIds.splice(0) } } });
      }
      if (universitySupervisorIds.length > 0) {
        await prisma.universitySupervisorProfile.deleteMany({
          where: { id: { in: universitySupervisorIds.splice(0) } },
        });
      }
      if (organizationSupervisorIds.length > 0) {
        await prisma.organizationSupervisorProfile.deleteMany({
          where: { id: { in: organizationSupervisorIds.splice(0) } },
        });
      }
      if (studentIds.length > 0) {
        await prisma.studentProfile.deleteMany({ where: { id: { in: studentIds.splice(0) } } });
      }
      if (organizationIds.length > 0) {
        await prisma.organization.deleteMany({ where: { id: { in: organizationIds.splice(0) } } });
      }
      if (userIds.length > 0) {
        await prisma.auditLog.deleteMany({ where: { actorUserId: { in: userIds } } });
        const ids = userIds.splice(0);
        await prisma.userRole.deleteMany({ where: { userId: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: ids } } });
      }
      applicationIds.splice(0);
      attachmentIds.splice(0);
    }

    beforeAll(async () => {
      if (!connectionString) return;
      if (!enabled || !disposableConfirmed) {
        throw new Error("Set RUN_ATTACHMENT_TERMINATION_INTEGRATION=true and OUTBOX_TEST_DB_DISPOSABLE=true.");
      }
      if (process.env.NEON_BRANCH !== "test") {
        throw new Error("Refusing attachment termination integration tests unless NEON_BRANCH=test.");
      }
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db" || target.hostname.includes("-pooler")) {
        throw new Error("Refusing attachment termination integration tests outside direct test_db.");
      }
      target.searchParams.set("application_name", applicationName);
      prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString(), max: 10 }) });
      await prisma.$connect();
      if (!(await prisma.user.findUnique({ where: { id: SYSTEM_USER_ID }, select: { id: true } }))) {
        throw new Error("The disposable integration database is missing the seeded SYSTEM user.");
      }
    }, 60_000);

    async function createBaseFixtures() {
      adminId = await createUser("admin");
      admin = actor(adminId, "ADMIN");
      organizationId = randomUUID();
      organizationIds.push(organizationId);
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: `Termination Integration ${run}`,
          status: "ACTIVE",
          proposedByUserId: adminId,
          approvedByUserId: adminId,
          approvedAt: new Date(),
        },
      });
      organizationSupervisorUserId = await createUser("organization-supervisor", "ORGANIZATION_SUPERVISOR");
      organizationSupervisorId = randomUUID();
      organizationSupervisorIds.push(organizationSupervisorId);
      await prisma.organizationSupervisorProfile.create({
        data: { id: organizationSupervisorId, userId: organizationSupervisorUserId, organizationId },
      });
    }

    beforeEach(async () => {
      await cleanupFixtures();
      await createBaseFixtures();
    }, 60_000);

    afterAll(async () => {
      if (!prisma) return;
      await cleanupFixtures();
      await prisma.$disconnect();
    }, 60_000);

    it("commits termination status, record, and audit together; audit failure rolls all three back", async () => {
      const category = await createReason(false, "atomic");
      const supervisor = await createUniversitySupervisor("atomic-supervisor");
      const fixture = await createAttachment({
        label: "atomic",
        universitySupervisorId: supervisor.profileId,
      });
      const failingAudit: Pick<AuditRepository, "record"> = {
        record: async () => {
          throw new Error("injected audit failure");
        },
      };
      await expect(
        makeTerminationService(new PrismaTerminationRepository(), failingAudit).terminate(
          fixture.student.actor,
          {
            attachmentId: fixture.id,
            reasonCategoryId: category.id,
            reasonDescription: "The placement is no longer workable",
          },
        ),
      ).rejects.toThrow(/injected audit failure/);
      expect(await prisma.attachment.findUnique({ where: { id: fixture.id } })).toMatchObject({ status: "ACTIVE" });
      expect(await prisma.terminationRecord.findUnique({ where: { attachmentId: fixture.id } })).toBeNull();
      expect(await prisma.auditLog.count({ where: { targetId: fixture.id } })).toBe(0);

      const outcome = await makeTerminationService().terminate(fixture.student.actor, {
        attachmentId: fixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "The placement is no longer workable",
      });
      expect(outcome).toMatchObject({ attachmentId: fixture.id, status: "ENDED_EARLY", initiatedByType: "STUDENT" });
      expect(await prisma.attachment.findUnique({ where: { id: fixture.id } })).toMatchObject({
        status: "ENDED_EARLY",
        outcome: null,
      });
      const termination = await prisma.terminationRecord.findUnique({ where: { attachmentId: fixture.id } });
      expect(termination).toMatchObject({ initiatedByType: "STUDENT", reasonCategoryId: category.id });
      const event = await prisma.auditLog.findFirst({ where: { targetId: fixture.id, action: "ATTACHMENT_TERMINATED" } });
      expect(event?.metadata).not.toHaveProperty("reasonDescription");
      expect(JSON.stringify(event?.metadata)).not.toContain("workable");
    });

    it("serializes concurrent termination attempts so only one termination record is created", async () => {
      const category = await createReason(false, "duplicate");
      const fixture = await createAttachment({ label: "duplicate" });
      const terminate = () => makeTerminationService().terminate(fixture.student.actor, {
        attachmentId: fixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "The placement is no longer workable",
      });
      const results = await Promise.allSettled([terminate(), terminate()]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      expect(await prisma.terminationRecord.count({ where: { attachmentId: fixture.id } })).toBe(1);
      expect(await prisma.attachment.findUnique({ where: { id: fixture.id } })).toMatchObject({ status: "ENDED_EARLY" });
    });

    it("lets a termination win over a lifecycle candidate already selected by the job", async () => {
      const category = await createReason(false, "lifecycle-race");
      const supervisor = await createUniversitySupervisor("lifecycle-race-supervisor");
      const fixture = await createAttachment({
        label: "lifecycle-race",
        universitySupervisorId: supervisor.profileId,
        status: "CONFIRMED",
      });
      let signalLock!: () => void;
      let releaseLock!: () => void;
      const lockRequested = new Promise<void>((resolve) => { signalLock = resolve; });
      const lockReleased = new Promise<void>((resolve) => { releaseLock = resolve; });
      class PausingLifecycleRepository extends PrismaAttachmentLifecycleRepository {
        override async lockAttachment(tx: Tx, id: string): Promise<boolean> {
          signalLock();
          await lockReleased;
          return super.lockAttachment(tx, id);
        }
      }

      const job = makeLifecycleService(new PausingLifecycleRepository()).run();
      await lockRequested;
      try {
        await makeTerminationService().terminate(fixture.student.actor, {
          attachmentId: fixture.id,
          reasonCategoryId: category.id,
          reasonDescription: "The placement is no longer workable",
        });
      } finally {
        releaseLock();
      }
      const result = await job;
      expect(result).toMatchObject({ activated: 0, skipped: 1, failed: 0, itemsProcessed: 1, status: "SUCCESS" });
      expect(await prisma.attachment.findUnique({ where: { id: fixture.id } })).toMatchObject({ status: "ENDED_EARLY" });
      expect(await prisma.terminationRecord.count({ where: { attachmentId: fixture.id } })).toBe(1);
    });

    it("serializes termination against supervisor assignment and refuses the assignment after termination", async () => {
      const category = await createReason(false, "assignment-race");
      const supervisor = await createUniversitySupervisor("assignment-race-supervisor");
      const replacement = await createUniversitySupervisor("assignment-race-replacement");
      const fixture = await createAttachment({
        label: "assignment-race",
        universitySupervisorId: supervisor.profileId,
      });
      let signalLock!: () => void;
      let releaseLock!: () => void;
      const lockAcquired = new Promise<void>((resolve) => { signalLock = resolve; });
      const lockReleased = new Promise<void>((resolve) => { releaseLock = resolve; });
      class PausingTerminationRepository extends PrismaTerminationRepository {
        override async lockAttachment(tx: Tx, id: string) {
          const row = await super.lockAttachment(tx, id);
          signalLock();
          await lockReleased;
          return row;
        }
      }
      const termination = makeTerminationService(new PausingTerminationRepository()).terminate(
        fixture.student.actor,
        {
          attachmentId: fixture.id,
          reasonCategoryId: category.id,
          reasonDescription: "The placement is no longer workable",
        },
      );
      await lockAcquired;
      const assignment = new AttachmentService({
        repo: new PrismaAttachmentRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
      }).assignUniversitySupervisor(admin, fixture.id, { universitySupervisorId: replacement.profileId });
      await waitForLockWait();
      releaseLock();
      await termination;
      await expect(assignment).rejects.toThrow(/cannot assign|changed/i);
      expect(await prisma.attachment.findUnique({ where: { id: fixture.id } })).toMatchObject({
        status: "ENDED_EARLY",
        universitySupervisorId: supervisor.profileId,
      });
    });

    it("refuses an Admin cancellation of the accepted application while its attachment is terminated", async () => {
      const category = await createReason(false, "cancel-race");
      const fixture = await createAttachment({ label: "cancel-race" });
      const cancellation = new ApplicationAdminService({
        repo: new PrismaApplicationAdminRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        clearance: new PrismaReapplicationClearanceGate(),
        notifications: createTestNotificationEmitter().emitter,
      }).cancel(admin, fixture.applicationId, { reason: "The placement should be withdrawn" });
      const termination = makeTerminationService().terminate(fixture.student.actor, {
        attachmentId: fixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "The placement is no longer workable",
      });
      const [cancelResult, terminationResult] = await Promise.allSettled([cancellation, termination]);
      expect(cancelResult.status).toBe("rejected");
      expect(terminationResult.status).toBe("fulfilled");
      expect(await prisma.attachment.findUnique({ where: { id: fixture.id } })).toMatchObject({ status: "ENDED_EARLY" });
      expect(await prisma.attachmentApplication.findUnique({ where: { id: fixture.applicationId } })).toMatchObject({
        status: "ACCEPTED",
      });
    });

    it("holds the reason category share lock through termination while deactivation waits", async () => {
      const category = await createReason(false, "deactivation-race");
      const fixture = await createAttachment({ label: "deactivation-race" });
      let signalCategoryLock!: () => void;
      let releaseCategoryLock!: () => void;
      const categoryLockAcquired = new Promise<void>((resolve) => { signalCategoryLock = resolve; });
      const categoryLockReleased = new Promise<void>((resolve) => { releaseCategoryLock = resolve; });
      class PausingTerminationRepository extends PrismaTerminationRepository {
        override async lockCategoryForShare(tx: Tx, id: string) {
          const row = await super.lockCategoryForShare(tx, id);
          signalCategoryLock();
          await categoryLockReleased;
          return row;
        }
      }
      const termination = makeTerminationService(new PausingTerminationRepository()).terminate(
        fixture.student.actor,
        {
          attachmentId: fixture.id,
          reasonCategoryId: category.id,
          reasonDescription: "The placement is no longer workable",
        },
      );
      await categoryLockAcquired;
      const deactivation = new TerminationReasonService({
        repo: new PrismaTerminationReasonRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
      }).deactivate(admin, category.id);
      await waitForLockWait();
      releaseCategoryLock();
      await termination;
      await deactivation;
      expect(await prisma.terminationReasonCategory.findUnique({ where: { id: category.id } })).toMatchObject({
        isActive: false,
      });
      expect(await prisma.terminationRecord.count({ where: { attachmentId: fixture.id } })).toBe(1);
    });

    it("grants clearance once, uses the database clock, and enforces the paired columns", async () => {
      const category = await createReason(true, "clearance-race");
      const fixture = await createAttachment({ label: "clearance-race" });
      await makeTerminationService().terminate(fixture.student.actor, {
        attachmentId: fixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "The placement is no longer workable",
      });
      const before = await databaseClock();
      const grants = await Promise.allSettled([
        makeTerminationService().grantClearance(admin, fixture.id),
        makeTerminationService().grantClearance(admin, fixture.id),
      ]);
      const after = await databaseClock();
      expect(grants.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(grants.filter((result) => result.status === "rejected")).toHaveLength(1);
      const record = await prisma.terminationRecord.findUnique({ where: { attachmentId: fixture.id } });
      expect(record?.clearanceGrantedAt).not.toBeNull();
      expect(record!.clearanceGrantedAt!.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(record!.clearanceGrantedAt!.getTime()).toBeLessThanOrEqual(after.getTime());
      expect(record?.clearanceGrantedByAdminId).toBe(adminId);
      await expect(prisma.$executeRaw`
        UPDATE termination_records
           SET "clearanceGrantedAt" = NULL
         WHERE "attachmentId" = ${fixture.id}`).rejects.toThrow();
      expect(await prisma.terminationRecord.findUnique({ where: { attachmentId: fixture.id } })).toMatchObject({
        clearanceGrantedByAdminId: adminId,
      });
    });

    it("blocks both application create paths until clearance, then allows them; non-clearance reasons never block", async () => {
      const requiredCategory = await createReason(true, "requires-clearance");
      const studentFixture = await createAttachment({ label: "clearance-gated" });
      await makeTerminationService().terminate(studentFixture.student.actor, {
        attachmentId: studentFixture.id,
        reasonCategoryId: requiredCategory.id,
        reasonDescription: "The placement is no longer workable",
      });
      const gate = new PrismaReapplicationClearanceGate();
      const studentApplications = new ApplicationService({
        repo: new PrismaApplicationRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        clearance: gate,
      });
      const adminApplications = new ApplicationAdminService({
        repo: new PrismaApplicationAdminRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
        clearance: gate,
      });

      await expect(
        studentApplications.create(studentFixture.student.actor, { organizationId }),
      ).rejects.toThrow(/administrator must clear/);
      await expect(
        adminApplications.create(admin, { studentId: studentFixture.student.studentId, organizationId }),
      ).rejects.toThrow(/cleared by an administrator/);

      await makeTerminationService().grantClearance(admin, studentFixture.id);
      const studentApplication = await studentApplications.create(studentFixture.student.actor, { organizationId });
      applicationIds.push(studentApplication.id);
      await studentApplications.cancel(studentFixture.student.actor, studentApplication.id, {});
      const adminApplication = await adminApplications.create(admin, {
        studentId: studentFixture.student.studentId,
        organizationId,
      });
      applicationIds.push(adminApplication.id);

      const nonRequiredCategory = await createReason(false, "no-clearance");
      const otherStudent = await createStudent("non-clearance");
      const otherAttachment = await createAttachment({ label: "non-clearance", student: otherStudent });
      await makeTerminationService().terminate(otherStudent.actor, {
        attachmentId: otherAttachment.id,
        reasonCategoryId: nonRequiredCategory.id,
        reasonDescription: "The placement is no longer workable",
      });
      const allowed = await studentApplications.create(otherStudent.actor, { organizationId });
      applicationIds.push(allowed.id);
      expect(allowed.status).toBe("DRAFT");
    });

    it("selects the latest replaceable ENDED_EARLY attachment without choosing successors, completed, or other students", async () => {
      const category = await createReason(false, "replace-selection");
      const studentFixture = await createAttachment({ label: "replace-selection-a", status: "CONFIRMED" });
      const newerFixture = await createAttachment({ label: "replace-selection-b", student: studentFixture.student, status: "CONFIRMED" });
      await makeTerminationService().terminate(studentFixture.student.actor, {
        attachmentId: studentFixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "The first replacement candidate",
      });
      await makeTerminationService().terminate(studentFixture.student.actor, {
        attachmentId: newerFixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "The newer replacement candidate",
      });
      await prisma.terminationRecord.update({
        where: { attachmentId: studentFixture.id },
        data: { terminatedAt: new Date("2026-11-20T10:00:00.000Z") },
      });
      await prisma.terminationRecord.update({
        where: { attachmentId: newerFixture.id },
        data: { terminatedAt: new Date("2026-11-21T10:00:00.000Z") },
      });

      const completedFixture = await createAttachment({ label: "replace-completed", student: studentFixture.student });
      await prisma.attachment.update({ where: { id: completedFixture.id }, data: { status: "COMPLETED" } });

      const successorFixture = await createAttachment({ label: "replace-successor", student: studentFixture.student });
      await prisma.attachment.update({
        where: { id: successorFixture.id },
        data: { previousAttachmentId: studentFixture.id },
      });

      const otherStudent = await createStudent("replace-other");
      const otherFixture = await createAttachment({ label: "replace-other", student: otherStudent });
      await makeTerminationService().terminate(otherStudent.actor, {
        attachmentId: otherFixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "Another student's replacement candidate",
      });

      await prisma.attachment.update({
        where: { id: studentFixture.id },
        data: { updatedAt: new Date("2026-11-19T10:00:00.000Z") },
      });
      const selected = await prisma.$transaction(async (tx) =>
        new PrismaApplicationOrgRepository().findReplaceableAttachmentForUpdate(tx, studentFixture.student.studentId),
      );
      expect(selected).toBe(newerFixture.id);
    });

    it("links replacements in a chain and each next acceptance uses the previous replacement", async () => {
      const category = await createReason(false, "replace-chain");
      const studentFixture = await createAttachment({ label: "replace-chain" });
      await makeTerminationService().terminate(studentFixture.student.actor, {
        attachmentId: studentFixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "End the first attachment",
      });
      const organizationSupervisorActor = actor(
        organizationSupervisorUserId,
        "ORGANIZATION_SUPERVISOR",
        { organizationSupervisor: [{ profileId: organizationSupervisorId, organizationId }] },
      );
      const orgApplications = new ApplicationOrgService({
        repo: new PrismaApplicationOrgRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
      });
      const clock = await databaseClock();
      const firstApplicationId = await createClaimedApplication("replace-chain-first", studentFixture.student.studentId);
      const firstAcceptance = await orgApplications.accept(
        organizationSupervisorActor,
        firstApplicationId,
        { startDate: new Date(clock.getTime() + 86_400_000), endDate: new Date(clock.getTime() + 30 * 86_400_000) },
      );
      const firstReplacementId = firstAcceptance.attachmentId!;
      attachmentIds.push(firstReplacementId);
      expect((await prisma.attachment.findUnique({ where: { id: firstReplacementId } }))?.previousAttachmentId)
        .toBe(studentFixture.id);

      await makeTerminationService().terminate(studentFixture.student.actor, {
        attachmentId: firstReplacementId,
        reasonCategoryId: category.id,
        reasonDescription: "End the replacement attachment",
      });
      const secondApplicationId = await createClaimedApplication("replace-chain-second", studentFixture.student.studentId);
      const secondAcceptance = await orgApplications.accept(
        organizationSupervisorActor,
        secondApplicationId,
        { startDate: new Date(clock.getTime() + 86_400_000), endDate: new Date(clock.getTime() + 30 * 86_400_000) },
      );
      attachmentIds.push(secondAcceptance.attachmentId!);
      expect((await prisma.attachment.findUnique({ where: { id: secondAcceptance.attachmentId! } }))?.previousAttachmentId)
        .toBe(firstReplacementId);
    });

    it("rejects two attachments that claim the same predecessor", async () => {
      const studentFixture = await createAttachment({ label: "replace-backstop" });
      const predecessor = studentFixture.id;
      const firstApplicationId = randomUUID();
      const secondApplicationId = randomUUID();
      applicationIds.push(firstApplicationId, secondApplicationId);
      await prisma.attachmentApplication.createMany({
        data: [
          {
            id: firstApplicationId,
            studentId: studentFixture.student.studentId,
            organizationId,
            createdById: adminId,
            status: "ACCEPTED",
            reviewedById: adminId,
            reviewedAt: new Date(),
            claimedBySupervisorId: organizationSupervisorId,
            claimedAt: new Date(),
          },
          {
            id: secondApplicationId,
            studentId: studentFixture.student.studentId,
            organizationId,
            createdById: adminId,
            status: "ACCEPTED",
            reviewedById: adminId,
            reviewedAt: new Date(),
            claimedBySupervisorId: organizationSupervisorId,
            claimedAt: new Date(),
          },
        ],
      });
      const firstAttachmentId = randomUUID();
      const secondAttachmentId = randomUUID();
      attachmentIds.push(firstAttachmentId, secondAttachmentId);
      await prisma.attachment.create({
        data: {
          id: firstAttachmentId,
          applicationId: firstApplicationId,
          studentId: studentFixture.student.studentId,
          organizationId,
          organizationSupervisorId,
          previousAttachmentId: predecessor,
          status: "CONFIRMED",
          startDate: new Date("2026-12-01T00:00:00.000Z"),
          endDate: new Date("2027-02-28T00:00:00.000Z"),
          reportingPeriodLengthDays: 7,
        },
      });
      await expect(prisma.attachment.create({
        data: {
          id: secondAttachmentId,
          applicationId: secondApplicationId,
          studentId: studentFixture.student.studentId,
          organizationId,
          organizationSupervisorId,
          previousAttachmentId: predecessor,
          status: "CONFIRMED",
          startDate: new Date("2026-12-01T00:00:00.000Z"),
          endDate: new Date("2027-02-28T00:00:00.000Z"),
          reportingPeriodLengthDays: 7,
        },
      })).rejects.toThrow();
    });

    it("rolls back replacement attachment creation when acceptance audit fails", async () => {
      const category = await createReason(false, "replace-atomic");
      const studentFixture = await createAttachment({ label: "replace-atomic" });
      await makeTerminationService().terminate(studentFixture.student.actor, {
        attachmentId: studentFixture.id,
        reasonCategoryId: category.id,
        reasonDescription: "End the attachment before replacement",
      });
      const applicationId = await createClaimedApplication("replace-atomic", studentFixture.student.studentId);
      const clock = await databaseClock();
      const orgApplications = new ApplicationOrgService({
        repo: new PrismaApplicationOrgRepository(),
        audit: {
          record: async () => {
            throw new Error("injected replacement audit failure");
          },
        },
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
      });
      await expect(orgApplications.accept(
        actor(organizationSupervisorUserId, "ORGANIZATION_SUPERVISOR", {
          organizationSupervisor: [{ profileId: organizationSupervisorId, organizationId }],
        }),
        applicationId,
        { startDate: new Date(clock.getTime() + 86_400_000), endDate: new Date(clock.getTime() + 30 * 86_400_000) },
      )).rejects.toThrow(/injected replacement audit failure/);
      expect(await prisma.attachment.count({ where: { previousAttachmentId: studentFixture.id } })).toBe(0);
      expect(await prisma.attachmentApplication.findUnique({ where: { id: applicationId } }))
        .toMatchObject({ status: "CLAIMED" });
    });

    it("shows previousAttachmentId in student attachment reads", async () => {
      const studentFixture = await createAttachment({ label: "replace-read" });
      const newAttachmentId = randomUUID();
      const applicationId = randomUUID();
      applicationIds.push(applicationId);
      attachmentIds.push(newAttachmentId);
      await prisma.attachmentApplication.create({
        data: {
          id: applicationId,
          studentId: studentFixture.student.studentId,
          organizationId,
          createdById: adminId,
          status: "ACCEPTED",
          reviewedById: adminId,
          reviewedAt: new Date(),
          claimedBySupervisorId: organizationSupervisorId,
          claimedAt: new Date(),
        },
      });
      await prisma.attachment.create({
        data: {
          id: newAttachmentId,
          applicationId,
          studentId: studentFixture.student.studentId,
          organizationId,
          organizationSupervisorId,
          previousAttachmentId: studentFixture.id,
          status: "CONFIRMED",
          startDate: new Date("2026-12-01T00:00:00.000Z"),
          endDate: new Date("2027-02-28T00:00:00.000Z"),
          reportingPeriodLengthDays: 7,
        },
      });
      const attachmentRead = new AttachmentService({
        repo: new PrismaAttachmentRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
      });
      const view = await attachmentRead.getMine(studentFixture.student.actor, newAttachmentId);
      expect(view.previousAttachmentId).toBe(studentFixture.id);
    });

    it("authorizes each termination initiator over HTTP and returns 404 for an unrelated user", async () => {
      const category = await createReason(true, "http");
      const organizationSupervisorUserId = await createUser("http-organization-supervisor", "ORGANIZATION_SUPERVISOR");
      const orgSupervisorProfileId = randomUUID();
      organizationSupervisorIds.push(orgSupervisorProfileId);
      await prisma.organizationSupervisorProfile.create({
        data: { id: orgSupervisorProfileId, userId: organizationSupervisorUserId, organizationId },
      });
      const uniSupervisor = await createUniversitySupervisor("http-university-supervisor");
      const studentFixture = await createAttachment({ label: "http-student" });
      const organizationFixture = await createAttachment({
        label: "http-organization",
        universitySupervisorId: uniSupervisor.profileId,
        organizationSupervisorId: orgSupervisorProfileId,
      });
      const universityFixture = await createAttachment({
        label: "http-university",
        universitySupervisorId: uniSupervisor.profileId,
      });
      const adminFixture = await createAttachment({ label: "http-admin" });
      const outsiderFixture = await createAttachment({ label: "http-outsider-target" });
      const outsider = await createStudent("http-outsider");

      const actors = new Map<string, ActorContext>([
        ["student", studentFixture.student.actor],
        ["organization", actor(organizationSupervisorUserId, "ORGANIZATION_SUPERVISOR", {
          organizationSupervisor: [{ profileId: orgSupervisorProfileId, organizationId }],
        })],
        ["university", uniSupervisor.actor],
        ["admin", admin],
        ["outsider", outsider.actor],
      ]);
      const authenticate: RequestHandler = (req, _res, next) => {
        const key = req.header("authorization")?.replace(/^Bearer /, "");
        const currentActor = key ? actors.get(key) : undefined;
        if (!currentActor) {
          next(Errors.unauthenticated());
          return;
        }
        req.actor = currentActor;
        next();
      };
      const app = express();
      app.use(express.json());
      const service = makeTerminationService();
      app.use(
        "/api/v1/terminations",
        createTerminationRouter(
          service,
          authenticate,
          requireRole("STUDENT", "ORGANIZATION_SUPERVISOR", "UNIVERSITY_SUPERVISOR", "ADMIN"),
        ),
      );
      app.use(
        "/api/v1/admin/terminations",
        createTerminationAdminRouter(service, authenticate, requireRole("ADMIN")),
      );
      app.use(errorHandler);

      const postTermination = async (token: string, attachmentId: string) =>
        request(app)
          .post("/api/v1/terminations")
          .set("Authorization", `Bearer ${token}`)
          .send({
            attachmentId,
            reasonCategoryId: category.id,
            reasonDescription: "The placement is no longer workable",
          });
      const [studentResult, organizationResult, universityResult, adminResult, outsiderResult] = await Promise.all([
        postTermination("student", studentFixture.id),
        postTermination("organization", organizationFixture.id),
        postTermination("university", universityFixture.id),
        postTermination("admin", adminFixture.id),
        postTermination("outsider", outsiderFixture.id),
      ]);
      expect(studentResult.status).toBe(201);
      expect(studentResult.body).toMatchObject({ initiatedByType: "STUDENT" });
      expect(organizationResult.status).toBe(201);
      expect(organizationResult.body).toMatchObject({ initiatedByType: "ORGANIZATION" });
      expect(universityResult.status).toBe(201);
      expect(universityResult.body).toMatchObject({ initiatedByType: "UNIVERSITY" });
      expect(adminResult.status).toBe(201);
      expect(adminResult.body).toMatchObject({ initiatedByType: "UNIVERSITY" });
      expect(outsiderResult.status).toBe(404);
      const awaiting = await request(app)
        .get("/api/v1/admin/terminations?awaitingClearance=true")
        .set("Authorization", "Bearer admin");
      expect(awaiting.status).toBe(200);
      expect(awaiting.body.items).toHaveLength(4);
      const clearance = await request(app)
        .post(`/api/v1/admin/terminations/${studentFixture.id}/clearance`)
        .set("Authorization", "Bearer admin");
      expect(clearance.status).toBe(200);
      const remaining = await request(app)
        .get("/api/v1/admin/terminations?awaitingClearance=true")
        .set("Authorization", "Bearer admin");
      expect(remaining.body.items).toHaveLength(3);
    });
  },
);
