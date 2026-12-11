/**
 * Organization lifecycle integration tests.
 *
 * Guards: TEST_DATABASE_URL, RUN_ORGANIZATION_INTEGRATION=true,
 *         OUTBOX_TEST_DB_DISPOSABLE=true, NEON_BRANCH=test, DB = test_db.
 */
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../src/infrastructure/logger";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaOrganizationRepository } from "../../src/modules/organization/organization.repository";
import { OrganizationService } from "../../src/modules/organization/organization.service";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_ORGANIZATION_INTEGRATION === "true";
const disposableConfirmed = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const emailPrefix = `organization-it-${run}-`;
const userIds: string[] = [];
const organizationIds: string[] = [];

describe.skipIf(!connectionString || !enabled || !disposableConfirmed)(
  "organization lifecycle on PostgreSQL",
  () => {
    let prisma: PrismaClient;

    function makeService() {
      return new OrganizationService({
        repo: new PrismaOrganizationRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 10_000, timeout: 20_000 }),
      });
    }

    async function createAdmin(label: string): Promise<{ id: string; actor: ActorContext }> {
      const id = randomUUID();
      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          email: `${emailPrefix}${label}@example.test`,
          passwordHash: "integration-hash",
          name: `Organization Test ${label}`,
          emailVerifiedAt: new Date(),
          roles: { create: [{ role: "ADMIN" }] },
        },
      });
      return {
        id,
        actor: {
          userId: id,
          status: "ACTIVE",
          roles: new Set(["ADMIN"]),
          profileIds: { organizationSupervisor: [] },
        } as ActorContext,
      };
    }

    async function cleanupFixtures() {
      if (organizationIds.length > 0) {
        await prisma.organization.deleteMany({ where: { id: { in: organizationIds.splice(0) } } });
      }
      for (const id of userIds.splice(0)) {
        await prisma.$executeRaw`DELETE FROM audit_logs WHERE "actorUserId" = ${id} OR "targetId" = ${id}`;
        await prisma.userRole.deleteMany({ where: { userId: id } });
        await prisma.user.delete({ where: { id } });
      }
    }

    beforeAll(async () => {
      if (!connectionString) return;
      if (!enabled || !disposableConfirmed) {
        throw new Error("Set RUN_ORGANIZATION_INTEGRATION=true and OUTBOX_TEST_DB_DISPOSABLE=true.");
      }
      if (process.env.NEON_BRANCH !== "test") {
        throw new Error("Refusing organization integration tests unless NEON_BRANCH=test.");
      }
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db") {
        throw new Error("Refusing to run organization integration tests outside test_db.");
      }
      if (target.hostname.includes("-pooler")) {
        throw new Error("Use a direct TEST_DATABASE_URL for PostgreSQL integration tests.");
      }
      target.searchParams.set("application_name", `organization-lifecycle-${run}`);
      prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString(), max: 6 }) });
      await prisma.$connect();
    }, 60_000);

    beforeEach(cleanupFixtures);
    afterAll(async () => {
      if (!prisma) return;
      await cleanupFixtures();
      await prisma.$disconnect();
    });

    it("allows exactly one concurrent approval and completes the lifecycle atomically", async () => {
      const admin = await createAdmin("lifecycle");
      const service = makeService();
      const organization = await service.create(admin.actor, { name: "Lifecycle Test Organization" });
      organizationIds.push(organization.id);

      const approvals = await Promise.allSettled([
        service.approve(admin.actor, organization.id),
        service.approve(admin.actor, organization.id),
      ]);
      expect(approvals.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(approvals.filter((result) => result.status === "rejected")).toHaveLength(1);

      await service.activate(admin.actor, organization.id);
      await service.suspend(admin.actor, organization.id, { reason: "Compliance review required" });
      await service.reinstate(admin.actor, organization.id);

      const final = await prisma.organization.findUnique({ where: { id: organization.id } });
      expect(final).toMatchObject({
        status: "ACTIVE",
        approvedByUserId: admin.id,
        suspendedByUserId: admin.id,
        rejectionReason: null,
        suspensionReason: "Compliance review required",
      });
      expect(final?.approvedAt).not.toBeNull();
      expect(final?.suspendedAt).not.toBeNull();
      expect(final?.reinstatedAt).not.toBeNull();
      expect(
        await prisma.auditLog.count({ where: { targetId: organization.id, action: { startsWith: "ORGANIZATION_" } } }),
      ).toBe(5);
    });

    it("stores rejection metadata and records only non-free-text audit metadata", async () => {
      const admin = await createAdmin("rejection");
      const service = makeService();
      const organization = await service.create(admin.actor, { name: "Rejected Test Organization" });
      organizationIds.push(organization.id);

      await service.reject(admin.actor, organization.id, { reason: "Required compliance evidence missing" });

      const rejected = await prisma.organization.findUnique({ where: { id: organization.id } });
      expect(rejected).toMatchObject({
        status: "REJECTED",
        rejectedByUserId: admin.id,
        rejectionReason: "Required compliance evidence missing",
      });
      const audit = await prisma.auditLog.findFirst({
        where: { targetId: organization.id, action: "ORGANIZATION_REJECTED" },
      });
      expect(JSON.stringify(audit?.metadata)).not.toContain("Required compliance evidence missing");
    });
  },
);
