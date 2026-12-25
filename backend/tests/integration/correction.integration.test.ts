import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaCorrectionRepository } from "../../src/modules/correction/correction.repository";
import { CorrectionService } from "../../src/modules/correction/correction.service";
import { PrismaNotificationRepository } from "../../src/modules/notification/notification.repository";
import { NotificationService } from "../../src/modules/notification/notification.service";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_CORRECTION_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const reason = "Corrected after checking the paperwork.";
const day = (offset: number) => {
  const today = new Date(new Date().toISOString().slice(0, 10));
  return new Date(today.getTime() + offset * 86_400_000);
};
const failingAudit: Pick<AuditRepository, "record"> = {
  record: async () => {
    throw new Error("injected audit failure");
  },
};

describe.skipIf(!connectionString || !enabled || !disposable)(
  "administrative corrections on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    let adminId: string;
    let organizationId: string;
    let orgSupervisorProfileId: string;
    let orgSupervisorUserId: string;
    const userIds: string[] = [];
    const studentIds: string[] = [];
    const uniIds: string[] = [];
    const applicationIds: string[] = [];
    const attachmentIds: string[] = [];

    const runTx = () => prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 });
    const corrections = (log: Pick<AuditRepository, "record"> = new PrismaAuditRepository()) =>
      new CorrectionService({
        repo: new PrismaCorrectionRepository(),
        audit: log,
        notifications: new NotificationService({ repo: new PrismaNotificationRepository() }),
        runTx: runTx(),
      });
    const admin = () =>
      ({
        userId: adminId,
        status: "ACTIVE",
        roles: new Set(["ADMIN"]),
        profileIds: { organizationSupervisor: [] },
      }) as unknown as ActorContext;

    async function createUser(label: string, status: "ACTIVE" | "DEACTIVATED" = "ACTIVE") {
      const id = randomUUID();
      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          email: `correction-${run}-${label}-${id}@example.test`,
          passwordHash: "integration-hash",
          name: `Correction ${label}`,
          status,
        },
      });
      return id;
    }

    async function createOrganization(label: string) {
      const id = randomUUID();
      await prisma.organization.create({
        data: {
          id,
          name: `Correction ${label} ${run}`,
          status: "ACTIVE",
          proposedByUserId: adminId,
          approvedByUserId: adminId,
          approvedAt: new Date(),
        },
      });
      return id;
    }

    async function createOrgSupervisor(organization: string, status: "ACTIVE" | "DEACTIVATED" = "ACTIVE") {
      const userId = await createUser("org-supervisor", status);
      const profileId = randomUUID();
      await prisma.organizationSupervisorProfile.create({
        data: { id: profileId, userId, organizationId: organization },
      });
      return { userId, profileId };
    }

    async function createStudent(registrationStatus: "CONFIRMED" | "PENDING" = "CONFIRMED") {
      const userId = await createUser("student");
      const id = randomUUID();
      studentIds.push(id);
      await prisma.studentProfile.create({
        data: {
          id,
          userId,
          registrationStatus,
          registrationDepartmentCode: "CIT",
          registrationNumber: `CIT-${run}-${randomUUID().slice(0, 8).toUpperCase()}`,
          course: "Information Technology",
          ...(registrationStatus === "CONFIRMED"
            ? {
                registrationDecidedAt: new Date(),
                registrationDecidedByUserId: adminId,
                registrationDecisionBasis: "test",
              }
            : {}),
        },
      });
      return { userId, id };
    }

    async function createAttachment(status: "CONFIRMED" | "ACTIVE" | "ENDED_EARLY" = "CONFIRMED") {
      const uniUserId = await createUser("university");
      const uniProfileId = randomUUID();
      uniIds.push(uniProfileId);
      await prisma.universitySupervisorProfile.create({
        data: { id: uniProfileId, userId: uniUserId },
      });
      const student = await createStudent();
      const applicationId = randomUUID();
      const id = randomUUID();
      applicationIds.push(applicationId);
      attachmentIds.push(id);
      await prisma.attachmentApplication.create({
        data: {
          id: applicationId,
          studentId: student.id,
          organizationId,
          createdById: student.userId,
          status: "ACCEPTED",
          reviewedById: adminId,
          reviewedAt: new Date(),
          claimedBySupervisorId: orgSupervisorProfileId,
          claimedAt: new Date(),
        },
      });
      await prisma.attachment.create({
        data: {
          id,
          applicationId,
          studentId: student.id,
          organizationId,
          organizationSupervisorId: orgSupervisorProfileId,
          universitySupervisorId: uniProfileId,
          status,
          startDate: day(10),
          endDate: day(100),
          reportingPeriodLengthDays: 7,
        },
      });
      return { id, student, uniUserId };
    }

    const notificationTypes = async (userId: string) =>
      (await prisma.notification.findMany({
        where: { recipientUserId: userId },
        orderBy: { createdAt: "asc" },
      })).map((row) => row.type);

    async function cleanup() {
      if (!prisma) return;
      await prisma.notification.deleteMany({ where: { recipientUserId: { in: userIds } } });
      await prisma.auditLog.deleteMany({
        where: {
          OR: [
            { targetId: { in: attachmentIds } },
            { targetId: { in: studentIds } },
            { actorUserId: { in: userIds } },
          ],
        },
      });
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
      target.searchParams.set("application_name", `correction-${run}`);
      prisma = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: target.toString(),
          max: 8,
          maxLifetimeSeconds: 240,
          idleTimeoutMillis: 30_000,
        }),
      });
      await prisma.$connect();
    }, 60_000);

    beforeEach(async () => {
      await cleanup();
      adminId = await createUser("admin");
      organizationId = await createOrganization("main");
      const supervisor = await createOrgSupervisor(organizationId);
      orgSupervisorProfileId = supervisor.profileId;
      orgSupervisorUserId = supervisor.userId;
    }, 60_000);

    afterAll(async () => {
      if (!prisma) return;
      await cleanup();
      await prisma.$disconnect();
    }, 60_000);

    it("corrects profile fields with a field-name-only audit row", async () => {
      const student = await createStudent();
      const result = await corrections().correctStudentProfile(admin(), student.id, {
        changes: { course: "Computer Science", phone: "+254712345678" },
        reason,
      });
      expect(result.changedFields).toEqual(["course", "phone"]);
      const updated = await prisma.studentProfile.findUniqueOrThrow({ where: { id: student.id } });
      expect(updated.course).toBe("Computer Science");
      expect(updated.phone).toBe("+254712345678");
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: student.id, action: "STUDENT_PROFILE_CORRECTED" },
      });
      expect(audit.metadata).toEqual({ fields: ["course", "phone"], reason });

      await corrections().correctStudentProfile(admin(), student.id, {
        changes: { course: "Computer Science" },
        reason,
      });
      expect(await prisma.auditLog.count({
        where: { targetId: student.id, action: "STUDENT_PROFILE_CORRECTED" },
      })).toBe(1);

      const pending = await createStudent("PENDING");
      await expect(corrections().correctStudentProfile(admin(), pending.id, {
        changes: { course: "CS" },
        reason,
      })).rejects.toThrow(/confirmed/);
    });

    it("renames an organization and audits only the field name", async () => {
      await corrections().correctOrganizationName(admin(), organizationId, { name: `Renamed ${run}`, reason });
      expect((await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } })).name).toBe(`Renamed ${run}`);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: organizationId, action: "ORGANIZATION_CORRECTED" },
      });
      expect(audit.metadata).toEqual({ fields: ["name"], reason });
    });

    it("corrects attachment dates atomically and rolls back audit failure", async () => {
      const attachment = await createAttachment();
      const dates = { startDate: day(20), endDate: day(120), reason };
      await expect(corrections(failingAudit).correctAttachmentDates(admin(), attachment.id, dates))
        .rejects.toThrow("injected audit failure");
      const unchanged = await prisma.attachment.findUniqueOrThrow({ where: { id: attachment.id } });
      expect(unchanged.startDate.getTime()).toBe(day(10).getTime());

      await corrections().correctAttachmentDates(admin(), attachment.id, dates);
      const updated = await prisma.attachment.findUniqueOrThrow({ where: { id: attachment.id } });
      expect(updated.startDate.getTime()).toBe(day(20).getTime());
      expect(updated.endDate.getTime()).toBe(day(120).getTime());
      expect(await notificationTypes(attachment.student.userId)).toEqual(["ATTACHMENT_DATES_CORRECTED"]);
      expect(await notificationTypes(orgSupervisorUserId)).toEqual(["ATTACHMENT_DATES_CORRECTED"]);

      await prisma.attachment.update({ where: { id: attachment.id }, data: { status: "ACTIVE" } });
      await expect(corrections().correctAttachmentDates(admin(), attachment.id, {
        startDate: day(40),
        endDate: day(140),
        reason,
      })).rejects.toThrow(/CONFIRMED/);
    });

    it("reassigns a supervisor within the organization and notifies both", async () => {
      const attachment = await createAttachment("ACTIVE");
      const replacement = await createOrgSupervisor(organizationId);
      await corrections().reassignOrganizationSupervisor(admin(), attachment.id, {
        organizationSupervisorProfileId: replacement.profileId,
        reason,
      });
      expect((await prisma.attachment.findUniqueOrThrow({ where: { id: attachment.id } })).organizationSupervisorId)
        .toBe(replacement.profileId);
      expect(await notificationTypes(orgSupervisorUserId)).toEqual(["ORGANIZATION_SUPERVISOR_REMOVED"]);
      expect(await notificationTypes(replacement.userId)).toEqual(["ORGANIZATION_SUPERVISOR_ASSIGNED"]);

      const otherOrganization = await createOrganization("other");
      const outsider = await createOrgSupervisor(otherOrganization);
      const inactive = await createOrgSupervisor(organizationId, "DEACTIVATED");
      for (const target of [outsider.profileId, inactive.profileId]) {
        await expect(corrections().reassignOrganizationSupervisor(admin(), attachment.id, {
          organizationSupervisorProfileId: target,
          reason,
        })).rejects.toThrow();
      }
    });

    it("serializes concurrent reassignments into a consistent chain", async () => {
      const attachment = await createAttachment("ACTIVE");
      const second = await createOrgSupervisor(organizationId);
      const third = await createOrgSupervisor(organizationId);
      const results = await Promise.allSettled([second, third].map((target) =>
        corrections().reassignOrganizationSupervisor(admin(), attachment.id, {
          organizationSupervisorProfileId: target.profileId,
          reason,
        }),
      ));
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
      const rows = (await prisma.auditLog.findMany({
        where: { targetId: attachment.id, action: "ATTACHMENT_ORG_SUPERVISOR_REASSIGNED" },
      })).map((row) => row.metadata as { fromSupervisorProfileId: string; toSupervisorProfileId: string });
      expect(rows).toHaveLength(2);
      const first = rows.find((row) => row.fromSupervisorProfileId === orgSupervisorProfileId)!;
      const last = rows.find((row) => row !== first)!;
      expect(last.fromSupervisorProfileId).toBe(first.toSupervisorProfileId);
    });
  },
  180_000,
);
