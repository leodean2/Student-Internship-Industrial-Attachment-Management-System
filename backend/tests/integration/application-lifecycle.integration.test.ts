/**
 * Phase 6 integration tests: application lifecycle constraints and service transitions.
 *
 * Tests exercise lifecycle constraints directly and application services against PostgreSQL.
 *
 * Guards: TEST_DATABASE_URL, RUN_APPLICATION_LIFECYCLE_INTEGRATION=true,
 *         OUTBOX_TEST_DB_DISPOSABLE=true, NEON_BRANCH=test, DB = test_db.
 */
import { randomUUID } from "node:crypto";
import express, { type RequestHandler } from "express";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { prismaTxRunner, type Tx } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditEvent } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { requireRole } from "../../src/modules/auth/auth.middleware";
import { PrismaApplicationRepository } from "../../src/modules/application/application.repository";
import { ApplicationService } from "../../src/modules/application/application.service";
import { PrismaApplicationAdminRepository } from "../../src/modules/application/application-admin.repository";
import { ApplicationAdminService } from "../../src/modules/application/application-admin.service";
import { PrismaApplicationOrgRepository } from "../../src/modules/application/application-org.repository";
import { ApplicationOrgService } from "../../src/modules/application/application-org.service";
import { createApplicationOrgRouter } from "../../src/modules/application/application-org.routes";
import { PrismaOrganizationRepository } from "../../src/modules/organization/organization.repository";
import { OrganizationService } from "../../src/modules/organization/organization.service";
import { PrismaAccountDeactivationRepository } from "../../src/modules/account-deactivation/account-deactivation.repository";
import { AccountDeactivationService } from "../../src/modules/account-deactivation/account-deactivation.service";
import { PrismaOutboxRepository } from "../../src/modules/email-outbox/outbox.repository";
import { PrismaReapplicationClearanceGate } from "../../src/modules/attachment-termination/termination.clearance";
import { errorHandler } from "../../src/shared/http/error-handler";
import { addMonthsUtc, utcDay } from "../../src/modules/application/application-org.dates";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_APPLICATION_LIFECYCLE_INTEGRATION === "true";
const disposableConfirmed = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Postgres error codes expected by the constraint tests. */
const PG = {
  CHECK_VIOLATION:    "23514",
  FK_VIOLATION:       "23503", // foreign_key_violation (insert/update referencing non-existent key)
  RESTRICT_VIOLATION: "23001", // restrict_violation (delete/update blocked by ON DELETE RESTRICT)
  UNIQUE_VIOLATION:   "23505",
} as const;

function pgCode(err: unknown): string | undefined {
  if (err == null || typeof err !== "object") return undefined;
  const e = err as Record<string, unknown>;
  // PrismaClientKnownRequestError wraps the Postgres error: code is in meta.code.
  if (typeof e["meta"] === "object" && e["meta"] !== null) {
    const meta = e["meta"] as Record<string, unknown>;
    if (typeof meta["code"] === "string") return meta["code"];
  }
  // Fallback: direct .code (native pg driver throws with code on the error itself).
  if (typeof e["code"] === "string") return e["code"];
  return undefined;
}

describe.skipIf(!connectionString || !enabled || !disposableConfirmed)(
  "attachment_applications lifecycle integrity constraints on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    const exec = (sql: string, ...p: unknown[]) => prisma.$executeRawUnsafe(sql, ...p);
    const query = <T>(sql: string, ...p: unknown[]) => prisma.$queryRawUnsafe<T[]>(sql, ...p);

    // Stable fixture IDs — unique per test run so parallel runs don't collide.
    const uid = (label: string) => `app-it-${run}-${label}`;
    const appId = (label: string) => uid(`app-${label}`);

    // IDs created during the run, cleaned up in afterAll/beforeEach.
    const createdAppIds: string[] = [];
    const createdUserIds: string[] = [];
    const createdOrgIds: string[] = [];
    const createdStudentIds: string[] = [];
    const createdOspIds: string[] = [];
    let reportingSchedulePeriodLengthDays: number | null = null;

    async function insertUser(label: string): Promise<string> {
      const id = uid(`u-${label}`);
      createdUserIds.push(id);
      await exec(
        `INSERT INTO users (id, email, "passwordHash", name, "updatedAt")
         VALUES ($1, $2, 'h', $3, now())
         ON CONFLICT (id) DO NOTHING`,
        id,
        `app-it-${run}-${label.toLowerCase()}@example.test`,
        `AppIT ${label}`,
      );
      return id;
    }

    async function insertStudentProfile(userId: string, label = ""): Promise<string> {
      const id = uid(`sp-${label || userId.slice(-6)}`);
      // registrationNumber must be non-null (ck_student_profiles_pending_has_number).
      // Use a synthetic number unique to this test run.
      const regNum = `CIT-${run}-${randomUUID().slice(0, 8).toUpperCase()}`;
      createdStudentIds.push(id);
      await exec(
        `INSERT INTO student_profiles
           (id, "userId", "registrationDepartmentCode", "registrationNumber")
         VALUES ($1, $2, 'CIT', $3)
         ON CONFLICT (id) DO NOTHING`,
        id,
        userId,
        regNum,
      );
      return id;
    }

    async function insertOrg(adminId: string): Promise<string> {
      const id = uid("org");
      createdOrgIds.push(id);
      await exec(
        `INSERT INTO organizations (id, name, "proposedByUserId", "updatedAt")
         VALUES ($1, 'App IT Org', $2, now())
         ON CONFLICT (id) DO NOTHING`,
        id,
        adminId,
      );
      return id;
    }

    async function insertOsp(userId: string, orgId: string): Promise<string> {
      const id = uid(`osp-${userId.slice(-6)}`);
      createdOspIds.push(id);
      await exec(
        `INSERT INTO organization_supervisor_profiles (id, "userId", "organizationId")
         VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING`,
        id,
        userId,
        orgId,
      );
      return id;
    }

    /** Insert a minimal DRAFT application and return its id. */
    async function insertApp(
      label: string,
      studentId: string,
      orgId: string,
      creatorId: string,
    ): Promise<string> {
      const id = appId(label);
      createdAppIds.push(id);
      await exec(
        `INSERT INTO attachment_applications
           (id, "studentId", "organizationId", "createdById", "updatedAt")
         VALUES ($1, $2, $3, $4, now())`,
        id,
        studentId,
        orgId,
        creatorId,
      );
      return id;
    }

    async function cleanupFixtures() {
      const appIds = [...createdAppIds];
      const ospIds = [...createdOspIds];
      const studentIds = [...createdStudentIds];
      const orgIds = [...createdOrgIds];
      const userIds = [...createdUserIds];
      if (
        appIds.length === 0 &&
        ospIds.length === 0 &&
        studentIds.length === 0 &&
        orgIds.length === 0 &&
        userIds.length === 0
      ) return;

      await query<{ deleted_users: number }>(
        `WITH deleted_attachments AS (
           DELETE FROM attachments WHERE "applicationId" = ANY($1::text[]) RETURNING id
         ), deleted_applications AS (
           DELETE FROM attachment_applications
            WHERE id = ANY($1::text[]) AND (SELECT count(*) FROM deleted_attachments) >= 0
            RETURNING id
         ), deleted_supervisors AS (
           DELETE FROM organization_supervisor_profiles
            WHERE id = ANY($2::text[]) AND (SELECT count(*) FROM deleted_applications) >= 0
            RETURNING id
         ), deleted_students AS (
           DELETE FROM student_profiles
            WHERE id = ANY($3::text[]) AND (SELECT count(*) FROM deleted_applications) >= 0
            RETURNING id
         ), deleted_organizations AS (
           DELETE FROM organizations
            WHERE id = ANY($4::text[])
              AND (SELECT count(*) FROM deleted_supervisors) >= 0
              AND (SELECT count(*) FROM deleted_applications) >= 0
            RETURNING id
         ), deleted_audits AS (
           DELETE FROM audit_logs
            WHERE ("actorUserId" = ANY($5::text[]) OR "targetId" = ANY($5::text[]))
              AND (SELECT count(*) FROM deleted_organizations) >= 0
            RETURNING id
         ), deleted_outbox AS (
           DELETE FROM email_outbox
            WHERE "relatedUserId" = ANY($5::text[])
              AND (SELECT count(*) FROM deleted_organizations) >= 0
            RETURNING id
         ), deleted_notifications AS (
           DELETE FROM notifications
            WHERE "recipientUserId" = ANY($5::text[])
              AND (SELECT count(*) FROM deleted_organizations) >= 0
            RETURNING id
         ), deleted_refresh_tokens AS (
           DELETE FROM refresh_tokens
            WHERE "userId" = ANY($5::text[])
              AND (SELECT count(*) FROM deleted_organizations) >= 0
            RETURNING id
         ), deleted_roles AS (
           DELETE FROM user_roles
            WHERE "userId" = ANY($5::text[])
              AND (SELECT count(*) FROM deleted_organizations) >= 0
            RETURNING id
         ), deleted_users AS (
           DELETE FROM users
            WHERE id = ANY($5::text[])
              AND (SELECT count(*) FROM deleted_audits) >= 0
              AND (SELECT count(*) FROM deleted_outbox) >= 0
              AND (SELECT count(*) FROM deleted_notifications) >= 0
              AND (SELECT count(*) FROM deleted_refresh_tokens) >= 0
              AND (SELECT count(*) FROM deleted_roles) >= 0
              AND (SELECT count(*) FROM deleted_students) >= 0
            RETURNING id
         )
         SELECT count(*)::int AS deleted_users FROM deleted_users`,
        appIds,
        ospIds,
        studentIds,
        orgIds,
        userIds,
      );
      createdAppIds.splice(0, appIds.length);
      createdOspIds.splice(0, ospIds.length);
      createdStudentIds.splice(0, studentIds.length);
      createdOrgIds.splice(0, orgIds.length);
      createdUserIds.splice(0, userIds.length);
    }

    // ---------------------------------------------------------------------------
    // Setup / teardown
    // ---------------------------------------------------------------------------

    beforeAll(async () => {
      if (!connectionString || !enabled || !disposableConfirmed) return;
      if (process.env.NEON_BRANCH !== "test") {
        throw new Error(
          "Refusing application lifecycle integration tests unless NEON_BRANCH=test.",
        );
      }
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db") {
        throw new Error(
          "Refusing to run application lifecycle integration tests outside test_db.",
        );
      }
      if (target.hostname.includes("-pooler")) {
        throw new Error("Use a direct TEST_DATABASE_URL for integration tests.");
      }
      target.searchParams.set("application_name", `app-lifecycle-${run}`);
      prisma = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: target.toString(),
          max: 6,
          maxLifetimeSeconds: 240,
          idleTimeoutMillis: 30_000,
        }),
      });
      await prisma.$connect();
    }, 60_000);

    beforeEach(cleanupFixtures, 60_000);

    afterAll(async () => {
      if (!prisma) return;
      if (reportingSchedulePeriodLengthDays !== null) {
        await prisma.reportingScheduleConfig.update({
          where: { id: 1 },
          data: { periodLengthDays: reportingSchedulePeriodLengthDays },
        });
      }
      await cleanupFixtures();
      await prisma.$disconnect();
    }, 60_000);

    // ---------------------------------------------------------------------------
    // Shared fixture factory
    // ---------------------------------------------------------------------------

    async function makeFixtures(suffix = "") {
      const admin = await insertUser(`admin${suffix}`);
      const student = await insertUser(`student${suffix}`);
      const orgSup = await insertUser(`orgsup${suffix}`);
      const studentId = await insertStudentProfile(student, `s${suffix}`);
      const orgId = await insertOrg(admin);
      const ospId = await insertOsp(orgSup, orgId);
      return { admin, student, studentId, orgId, orgSup, ospId };
    }

    type TestRole = "ADMIN" | "STUDENT" | "ORGANIZATION_SUPERVISOR";

    function actor(
      userId: string,
      role: TestRole,
      profile: { student?: string; organizationSupervisor?: { profileId: string; organizationId: string }[] } = {},
    ): ActorContext {
      return {
        userId,
        status: "ACTIVE",
        roles: new Set([role]),
        profileIds: {
          student: profile.student,
          organizationSupervisor: profile.organizationSupervisor ?? [],
        },
      } as ActorContext;
    }

    async function activateUser(userId: string, role: TestRole): Promise<void> {
      await exec(
        `UPDATE users SET status = 'ACTIVE', "emailVerifiedAt" = now(), "updatedAt" = now() WHERE id = $1`,
        userId,
      );
      await prisma.userRole.create({ data: { id: randomUUID(), userId, role } });
    }

    async function createActiveOrganization(adminId: string, label: string): Promise<string> {
      const adminActor = actor(adminId, "ADMIN");
      const service = new OrganizationService({
        repo: new PrismaOrganizationRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
      });
      const organization = await service.create(adminActor, { name: `Application IT ${run} ${label}` });
      createdOrgIds.push(organization.id);
      await service.approve(adminActor, organization.id);
      await service.activate(adminActor, organization.id);
      return organization.id;
    }

    async function makeLifecycleFixtures(label: string) {
      const adminId = await insertUser(`${label}-admin`);
      const studentUserId = await insertUser(`${label}-student`);
      const supervisorUserId = await insertUser(`${label}-supervisor`);
      const colleagueUserId = await insertUser(`${label}-colleague`);
      await activateUser(adminId, "ADMIN");
      await activateUser(studentUserId, "STUDENT");
      await activateUser(supervisorUserId, "ORGANIZATION_SUPERVISOR");
      await activateUser(colleagueUserId, "ORGANIZATION_SUPERVISOR");

      const studentId = await insertStudentProfile(studentUserId, `${label}-student`);
      await exec(
        `UPDATE student_profiles
            SET university = 'Integration University',
                faculty = 'Computing',
                department = 'Information Technology',
                course = 'Information Technology',
                "yearOfStudy" = 3,
                phone = '+254712345678',
                "expectedGraduation" = DATE '2028-12-01'
          WHERE id = $1`,
        studentId,
      );

      const organizationId = await createActiveOrganization(adminId, label);
      const supervisorProfileId = await insertOsp(supervisorUserId, organizationId);
      const colleagueProfileId = await insertOsp(colleagueUserId, organizationId);

      return {
        adminId,
        admin: actor(adminId, "ADMIN"),
        studentUserId,
        student: actor(studentUserId, "STUDENT", { student: studentId }),
        studentId,
        organizationId,
        supervisorUserId,
        supervisor: actor(supervisorUserId, "ORGANIZATION_SUPERVISOR", {
          organizationSupervisor: [{ profileId: supervisorProfileId, organizationId }],
        }),
        supervisorProfileId,
        colleagueUserId,
        colleague: actor(colleagueUserId, "ORGANIZATION_SUPERVISOR", {
          organizationSupervisor: [{ profileId: colleagueProfileId, organizationId }],
        }),
        colleagueProfileId,
      };
    }

    function makeStudentService(
      repo = new PrismaApplicationRepository(),
      audit: Pick<PrismaAuditRepository, "record"> = new PrismaAuditRepository(),
    ) {
      return new ApplicationService({
        repo,
        audit,
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        clearance: new PrismaReapplicationClearanceGate(),
      });
    }

    function makeAdminApplicationService(
      repo = new PrismaApplicationAdminRepository(),
      audit: Pick<PrismaAuditRepository, "record"> = new PrismaAuditRepository(),
    ) {
      return new ApplicationAdminService({
        repo,
        audit,
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
        clearance: new PrismaReapplicationClearanceGate(),
      });
    }

    function makeOrgApplicationService(
      repo = new PrismaApplicationOrgRepository(),
      audit: Pick<PrismaAuditRepository, "record"> = new PrismaAuditRepository(),
    ) {
      return new ApplicationOrgService({
        repo,
        audit,
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
        notifications: createTestNotificationEmitter().emitter,
      });
    }

    function makeDeactivationService(repo = new PrismaAccountDeactivationRepository()) {
      return new AccountDeactivationService({
        repo,
        audit: new PrismaAuditRepository(),
        outbox: new PrismaOutboxRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
      });
    }

    function trackApp(id: string): string {
      if (!createdAppIds.includes(id)) createdAppIds.push(id);
      return id;
    }

    async function createDraft(fixture: Awaited<ReturnType<typeof makeLifecycleFixtures>>): Promise<string> {
      const created = await makeStudentService().create(fixture.student, { organizationId: fixture.organizationId });
      return trackApp(created.id);
    }

    async function submitAndApprove(
      fixture: Awaited<ReturnType<typeof makeLifecycleFixtures>>,
      id: string,
    ): Promise<void> {
      await makeStudentService().submit(fixture.student, id);
      await makeAdminApplicationService().approve(fixture.admin, id);
    }

    async function createClaimed(
      fixture: Awaited<ReturnType<typeof makeLifecycleFixtures>>,
    ): Promise<string> {
      const id = await createDraft(fixture);
      await submitAndApprove(fixture, id);
      await makeOrgApplicationService().claim(fixture.supervisor, id);
      return id;
    }

    async function createAccepted(
      fixture: Awaited<ReturnType<typeof makeLifecycleFixtures>>,
    ): Promise<{ applicationId: string; attachmentId: string }> {
      const applicationId = await createClaimed(fixture);
      const now = await dbNow();
      const startDate = utcDay(now);
      const endDate = addMonthsUtc(startDate, 6);
      const accepted = await makeOrgApplicationService().accept(fixture.supervisor, applicationId, { startDate, endDate });
      if (!accepted.attachmentId) throw new Error("Acceptance did not return an attachment id.");
      return { applicationId, attachmentId: accepted.attachmentId };
    }

    async function dbNow(): Promise<Date> {
      const rows = await query<{ now: Date | string }>(
        `SELECT (clock_timestamp() AT TIME ZONE 'UTC') AS now`,
      );
      const value = rows[0]?.now;
      if (value === undefined) throw new Error("Database clock query returned no result.");
      return value instanceof Date ? value : new Date(`${value.replace(" ", "T")}Z`);
    }

    async function auditFor(
      targetId: string,
    ): Promise<{ action: string; metadata: Record<string, unknown> | null; occurredAt: Date }[]> {
      return query<{ action: string; metadata: Record<string, unknown> | null; occurredAt: Date }>(
        `SELECT action, metadata, "occurredAt" FROM audit_logs
          WHERE "targetId" = $1 ORDER BY "occurredAt", id`,
        targetId,
      );
    }

    async function extraStudent(label: string) {
      const userId = await insertUser(`${label}-student`);
      await activateUser(userId, "STUDENT");
      const studentId = await insertStudentProfile(userId, label);
      await exec(
        `UPDATE student_profiles
            SET university = 'Integration University',
                faculty = 'Computing',
                department = 'Information Technology',
                course = 'Information Technology',
                "yearOfStudy" = 3,
                phone = '+254712345678',
                "expectedGraduation" = DATE '2028-12-01'
          WHERE id = $1`,
        studentId,
      );
      return { userId, studentId, actor: actor(userId, "STUDENT", { student: studentId }) };
    }

    async function makeActiveSupervisorForOrganization(userId: string, organizationId: string) {
      await activateUser(userId, "ORGANIZATION_SUPERVISOR");
      const profileId = await insertOsp(userId, organizationId);
      return actor(userId, "ORGANIZATION_SUPERVISOR", {
        organizationSupervisor: [{ profileId, organizationId }],
      });
    }

    function deferred() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }

    class PausingStudentApplicationRepository extends PrismaApplicationRepository {
      constructor(private readonly acquired: () => void, private readonly release: Promise<void>) {
        super();
      }

      override async lockOrganizationForShare(tx: Tx, organizationId: string) {
        const row = await super.lockOrganizationForShare(tx, organizationId);
        this.acquired();
        await this.release;
        return row;
      }
    }

    class PausingAdminApplicationRepository extends PrismaApplicationAdminRepository {
      constructor(private readonly acquired: () => void, private readonly release: Promise<void>) {
        super();
      }

      override async lockStudentForShare(tx: Tx, studentId: string) {
        const row = await super.lockStudentForShare(tx, studentId);
        this.acquired();
        await this.release;
        return row;
      }
    }

    class PausingOrgApplicationRepository extends PrismaApplicationOrgRepository {
      constructor(private readonly acquired: () => void, private readonly release: Promise<void>) {
        super();
      }

      override async lockOrganizationForShare(tx: Tx, organizationId: string) {
        const row = await super.lockOrganizationForShare(tx, organizationId);
        this.acquired();
        await this.release;
        return row;
      }
    }

    class SignalingOrganizationRepository extends PrismaOrganizationRepository {
      constructor(private readonly attempted: () => void) {
        super();
      }

      override async lockById(tx: Tx, id: string) {
        const locking = super.lockById(tx, id);
        this.attempted();
        return locking;
      }
    }

    class SignalingDeactivationRepository extends PrismaAccountDeactivationRepository {
      constructor(private readonly attempted: () => void) {
        super();
      }

      override async findAndLockTarget(tx: Tx, userId: string) {
        const locking = super.findAndLockTarget(tx, userId);
        this.attempted();
        return locking;
      }
    }

    // ---------------------------------------------------------------------------
    // Helpers that bring an application into a resolved status while satisfying
    // all other CHECKs. Used by the partial-index "unblocks" tests.
    // ---------------------------------------------------------------------------

    async function setRejected(id: string, reviewerId: string): Promise<void> {
      await exec(
        `UPDATE attachment_applications
         SET status = 'REJECTED', "reviewedById" = $2, "reviewedAt" = now(),
             "rejectionReason" = 'test rejection', "updatedAt" = now()
         WHERE id = $1`,
        id, reviewerId,
      );
    }

    async function setDeclined(id: string, reviewerId: string, ospId: string): Promise<void> {
      await exec(
        `UPDATE attachment_applications
         SET status = 'DECLINED', "reviewedById" = $2, "reviewedAt" = now(),
             "claimedBySupervisorId" = $3, "claimedAt" = now(),
             "declineReason" = 'test decline', "declinedAt" = now(), "updatedAt" = now()
         WHERE id = $1`,
        id, reviewerId, ospId,
      );
    }

    async function setAccepted(id: string, reviewerId: string, ospId: string): Promise<void> {
      await exec(
        `UPDATE attachment_applications
         SET status = 'ACCEPTED', "reviewedById" = $2, "reviewedAt" = now(),
             "claimedBySupervisorId" = $3, "claimedAt" = now(), "updatedAt" = now()
         WHERE id = $1`,
        id, reviewerId, ospId,
      );
    }

    async function setCancelled(id: string, cancellerId: string): Promise<void> {
      await exec(
        `UPDATE attachment_applications
         SET status = 'CANCELLED', "cancelledById" = $2, "cancelledAt" = now(), "updatedAt" = now()
         WHERE id = $1`,
        id, cancellerId,
      );
    }

    // ===========================================================================
    // ck_application_claim_required
    // status IN ('CLAIMED','ACCEPTED','DECLINED') requires claimedBySupervisorId
    // ===========================================================================

    it("ck_application_claim_required: CLAIMED without claimedBySupervisorId rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = appId("claim-req-1");
      createdAppIds.push(id);
      await expect(
        exec(
          `INSERT INTO attachment_applications
             (id, "studentId", "organizationId", status, "createdById",
              "reviewedById", "reviewedAt", "updatedAt")
           VALUES ($1, $2, $3, 'CLAIMED', $4, $4, now(), now())`,
          id, studentId, orgId, admin,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_claim_required: ACCEPTED without claimedBySupervisorId rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = appId("claim-req-2");
      createdAppIds.push(id);
      await expect(
        exec(
          `INSERT INTO attachment_applications
             (id, "studentId", "organizationId", status, "createdById",
              "reviewedById", "reviewedAt", "updatedAt")
           VALUES ($1, $2, $3, 'ACCEPTED', $4, $4, now(), now())`,
          id, studentId, orgId, admin,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_claim_required: DECLINED without claimedBySupervisorId rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("claim-req-3", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'DECLINED', "reviewedById" = $2, "reviewedAt" = now(),
               "declineReason" = 'no fit', "declinedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, admin,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_claim_required: CLAIMED with claimedBySupervisorId accepted", async () => {
      const { admin, studentId, orgId, ospId } = await makeFixtures();
      const id = await insertApp("claim-ok", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'CLAIMED', "reviewedById" = $2, "reviewedAt" = now(),
               "claimedBySupervisorId" = $3, "claimedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, admin, ospId,
        ),
      ).resolves.not.toThrow();
    });

    // ===========================================================================
    // ck_application_review_required
    // status IN ('APPROVED','REJECTED','CLAIMED','ACCEPTED','DECLINED') requires reviewedById
    // ===========================================================================

    it("ck_application_review_required: APPROVED without reviewedById rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("rev-req-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'APPROVED', "reviewedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_review_required: REJECTED without reviewedById rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("rev-req-2", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'REJECTED', "rejectionReason" = 'x', "updatedAt" = now()
           WHERE id = $1`,
          id,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_review_required: DECLINED without reviewedById rejected", async () => {
      const { admin, studentId, orgId, ospId } = await makeFixtures();
      const id = await insertApp("rev-req-3", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'DECLINED', "reviewedAt" = now(),
               "claimedBySupervisorId" = $2, "claimedAt" = now(),
               "declineReason" = 'no fit', "declinedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, ospId,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_review_required: APPROVED with reviewedById accepted", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("rev-ok", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'APPROVED', "reviewedById" = $2, "reviewedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, admin,
        ),
      ).resolves.not.toThrow();
    });

    // ===========================================================================
    // ck_application_ack_pending
    // status = 'ADMIN_CREATED' must have studentAcknowledgedAt IS NULL
    // ===========================================================================

    it("ck_application_ack_pending: ADMIN_CREATED with studentAcknowledgedAt rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = appId("ack-1");
      createdAppIds.push(id);
      await expect(
        exec(
          `INSERT INTO attachment_applications
             (id, "studentId", "organizationId", status, "createdById",
              "studentAcknowledgedAt", "updatedAt")
           VALUES ($1, $2, $3, 'ADMIN_CREATED', $4, now(), now())`,
          id, studentId, orgId, admin,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_ack_pending: ADMIN_CREATED without studentAcknowledgedAt accepted", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = appId("ack-ok");
      createdAppIds.push(id);
      await expect(
        exec(
          `INSERT INTO attachment_applications
             (id, "studentId", "organizationId", status, "createdById", "updatedAt")
           VALUES ($1, $2, $3, 'ADMIN_CREATED', $4, now())`,
          id, studentId, orgId, admin,
        ),
      ).resolves.not.toThrow();
    });

    it("ck_application_ack_pending: DRAFT with studentAcknowledgedAt is allowed", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("ack-draft-ok", studentId, orgId, admin);
      // ack_pending only guards ADMIN_CREATED; DRAFT may carry an acknowledgement.
      await expect(
        exec(
          `UPDATE attachment_applications
           SET "studentAcknowledgedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id,
        ),
      ).resolves.not.toThrow();
    });

    // ===========================================================================
    // ck_application_decline_recorded
    // status = 'DECLINED' requires declinedAt IS NOT NULL
    // ===========================================================================

    it("ck_application_decline_recorded: DECLINED without declinedAt rejected", async () => {
      const { admin, studentId, orgId, ospId } = await makeFixtures();
      const id = await insertApp("dec-rec-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'DECLINED', "reviewedById" = $2, "reviewedAt" = now(),
               "claimedBySupervisorId" = $3, "claimedAt" = now(),
               "declineReason" = 'no fit', "updatedAt" = now()
           WHERE id = $1`,
          id, admin, ospId,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_decline_recorded: DECLINED with declinedAt accepted", async () => {
      const { admin, studentId, orgId, ospId } = await makeFixtures();
      const id = await insertApp("dec-rec-ok", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'DECLINED', "reviewedById" = $2, "reviewedAt" = now(),
               "claimedBySupervisorId" = $3, "claimedAt" = now(),
               "declineReason" = 'no fit', "declinedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, admin, ospId,
        ),
      ).resolves.not.toThrow();
    });

    // ===========================================================================
    // ck_application_cancel_recorded
    // status = 'CANCELLED' requires cancelledAt IS NOT NULL AND cancelledById IS NOT NULL
    // ===========================================================================

    it("ck_application_cancel_recorded: CANCELLED without cancelledAt rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("can-rec-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'CANCELLED', "cancelledById" = $2, "updatedAt" = now()
           WHERE id = $1`,
          id, admin,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_cancel_recorded: CANCELLED without cancelledById rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("can-rec-2", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'CANCELLED', "cancelledAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_cancel_recorded: CANCELLED with both fields accepted", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("can-rec-ok", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'CANCELLED', "cancelledById" = $2, "cancelledAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, admin,
        ),
      ).resolves.not.toThrow();
    });

    // ===========================================================================
    // Pre-existing pairing constraints — verify they still fire after the correction
    // ===========================================================================

    it("ck_application_review_paired: reviewedById without reviewedAt rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("rev-pair-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET "reviewedById" = $2, "updatedAt" = now()
           WHERE id = $1`,
          id, admin,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_claim_paired: claimedBySupervisorId without claimedAt rejected", async () => {
      const { admin, studentId, orgId, ospId } = await makeFixtures();
      const id = await insertApp("claim-pair-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET "claimedBySupervisorId" = $2, "updatedAt" = now()
           WHERE id = $1`,
          id, ospId,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_rejection_reason: REJECTED without rejectionReason rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("rej-reason-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'REJECTED', "reviewedById" = $2, "reviewedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, admin,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    it("ck_application_decline_reason: DECLINED without declineReason rejected", async () => {
      const { admin, studentId, orgId, ospId } = await makeFixtures();
      const id = await insertApp("dec-reason-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'DECLINED', "reviewedById" = $2, "reviewedAt" = now(),
               "claimedBySupervisorId" = $3, "claimedAt" = now(),
               "declinedAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, admin, ospId,
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.CHECK_VIOLATION);
    });

    // ===========================================================================
    // cancelledById FK (RESTRICT / NO ACTION)
    // ===========================================================================

    it("cancelledById FK: non-existent userId rejected", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const id = await insertApp("fk-1", studentId, orgId, admin);
      await expect(
        exec(
          `UPDATE attachment_applications
           SET status = 'CANCELLED', "cancelledById" = $2, "cancelledAt" = now(), "updatedAt" = now()
           WHERE id = $1`,
          id, randomUUID(),
        ),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.FK_VIOLATION);
    });

    it("cancelledById FK RESTRICT: cannot delete a user who cancelled an application", async () => {
      const { admin, studentId, orgId } = await makeFixtures();
      const canceller = await insertUser("canceller");
      const id = await insertApp("fk-restrict", studentId, orgId, admin);
      await setCancelled(id, canceller);
      await expect(
        exec(`DELETE FROM users WHERE id = $1`, canceller),
      ).rejects.toSatisfy((e) => pgCode(e) === PG.RESTRICT_VIOLATION);
    });

    // ===========================================================================
    // Partial unique index: uq_application_one_unresolved_per_student
    //
    // The index covers statuses: ADMIN_CREATED, DRAFT, SUBMITTED, UNDER_REVIEW,
    // APPROVED, CLAIMED. A second row in any of those statuses for the same
    // student is rejected. Rows in REJECTED, DECLINED, ACCEPTED, CANCELLED are
    // outside the index and do not block a new unresolved application.
    // ===========================================================================

    // --- All six unresolved statuses block a second application ---

    it.each<[string, string, string]>([
      ["ADMIN_CREATED", `'ADMIN_CREATED'`, ""],
      ["DRAFT",         `'DRAFT'`,         ""],
      ["SUBMITTED",     `'SUBMITTED'`,     ""],
      ["UNDER_REVIEW",  `'UNDER_REVIEW'`,  ""],
      ["APPROVED",
        `'APPROVED', "reviewedById" = $rev, "reviewedAt" = now()`,
        "rev"],
      ["CLAIMED",
        `'CLAIMED',  "reviewedById" = $rev, "reviewedAt" = now(), "claimedBySupervisorId" = $osp, "claimedAt" = now()`,
        "rev,osp"],
    ])(
      "uq_application_one_unresolved_per_student: second %s for same student rejected",
      async (status, _statusLiteral, _bindLabel) => {
        const { admin, studentId, orgId, ospId } = await makeFixtures(`-unres-${status}`);
        // Insert the first application directly in the target status.
        const firstId = appId(`unres-first-${status}`);
        createdAppIds.push(firstId);
        if (status === "ADMIN_CREATED" || status === "DRAFT") {
          await exec(
            `INSERT INTO attachment_applications
               (id, "studentId", "organizationId", status, "createdById", "updatedAt")
             VALUES ($1, $2, $3, $4::"ApplicationStatus", $5, now())`,
            firstId, studentId, orgId, status, admin,
          );
        } else if (status === "SUBMITTED" || status === "UNDER_REVIEW") {
          await exec(
            `INSERT INTO attachment_applications
               (id, "studentId", "organizationId", status, "createdById", "updatedAt")
             VALUES ($1, $2, $3, $4::"ApplicationStatus", $5, now())`,
            firstId, studentId, orgId, status, admin,
          );
        } else if (status === "APPROVED") {
          await exec(
            `INSERT INTO attachment_applications
               (id, "studentId", "organizationId", status, "createdById",
                "reviewedById", "reviewedAt", "updatedAt")
             VALUES ($1, $2, $3, 'APPROVED', $4, $4, now(), now())`,
            firstId, studentId, orgId, admin,
          );
        } else {
          // CLAIMED
          await exec(
            `INSERT INTO attachment_applications
               (id, "studentId", "organizationId", status, "createdById",
                "reviewedById", "reviewedAt",
                "claimedBySupervisorId", "claimedAt", "updatedAt")
             VALUES ($1, $2, $3, 'CLAIMED', $4, $4, now(), $5, now(), now())`,
            firstId, studentId, orgId, admin, ospId,
          );
        }

        // Now attempt a second DRAFT for the same student.
        const secondId = appId(`unres-second-${status}`);
        createdAppIds.push(secondId);
        await expect(
          exec(
            `INSERT INTO attachment_applications
               (id, "studentId", "organizationId", "createdById", "updatedAt")
             VALUES ($1, $2, $3, $4, now())`,
            secondId, studentId, orgId, admin,
          ),
        ).rejects.toSatisfy((e) => pgCode(e) === PG.UNIQUE_VIOLATION);
      },
    );

    // --- Resolved statuses unblock a new application ---

    it.each([
      "REJECTED",
      "DECLINED",
      "ACCEPTED",
      "CANCELLED",
    ] as const)(
      "uq_application_one_unresolved_per_student: %s does not block a new DRAFT",
      async (resolvedStatus) => {
        const { admin, studentId, orgId, ospId } = await makeFixtures(`-res-${resolvedStatus}`);
        const firstId = await insertApp(`res-first-${resolvedStatus}`, studentId, orgId, admin);

        // Advance to the resolved status, satisfying all relevant CHECKs.
        if (resolvedStatus === "REJECTED") {
          await setRejected(firstId, admin);
        } else if (resolvedStatus === "DECLINED") {
          await setDeclined(firstId, admin, ospId);
        } else if (resolvedStatus === "ACCEPTED") {
          await setAccepted(firstId, admin, ospId);
        } else {
          await setCancelled(firstId, admin);
        }

        // A new DRAFT for the same student must succeed.
        const secondId = appId(`res-second-${resolvedStatus}`);
        createdAppIds.push(secondId);
        await expect(
          exec(
            `INSERT INTO attachment_applications
               (id, "studentId", "organizationId", "createdById", "updatedAt")
             VALUES ($1, $2, $3, $4, now())`,
            secondId, studentId, orgId, admin,
          ),
        ).resolves.not.toThrow();
      },
    );

    // --- Two resolved rows for the same student are allowed ---

    it("uq_application_one_unresolved_per_student: two CANCELLED rows for the same student allowed", async () => {
      const { admin, studentId, orgId } = await makeFixtures("-two-cancelled");
      const first = await insertApp("two-can-1", studentId, orgId, admin);
      await setCancelled(first, admin);
      const second = appId("two-can-2");
      createdAppIds.push(second);
      await exec(
        `INSERT INTO attachment_applications
           (id, "studentId", "organizationId", "createdById", "updatedAt")
         VALUES ($1, $2, $3, $4, now())`,
        second, studentId, orgId, admin,
      );
      await setCancelled(second, admin);
      const rows = await query<{ n: number }>(
        `SELECT count(*)::int AS n FROM attachment_applications
         WHERE "studentId" = $1 AND status = 'CANCELLED'`,
        studentId,
      );
      expect(rows[0]?.n).toBe(2);
    });

    // --- A second student is not affected by the first student's unresolved application ---

    it("uq_application_one_unresolved_per_student: unresolved app for student A does not block student B", async () => {
      const { admin, studentId: studentAId, orgId } = await makeFixtures("-iso-a");
      const studentB = await insertUser("iso-b");
      const studentBId = await insertStudentProfile(studentB, "iso-b");

      await insertApp("iso-a-unresolved", studentAId, orgId, admin);

      const bId = appId("iso-b-draft");
      createdAppIds.push(bId);
      await expect(
        exec(
          `INSERT INTO attachment_applications
             (id, "studentId", "organizationId", "createdById", "updatedAt")
           VALUES ($1, $2, $3, $4, now())`,
          bId, studentBId, orgId, admin,
        ),
      ).resolves.not.toThrow();
    });

    // ===========================================================================
    // Application services: PostgreSQL transactions, locks, constraints and HTTP
    // ===========================================================================

    it("serializes concurrent student and Admin creates through the unresolved-application index", async () => {
      const fixture = await makeLifecycleFixtures("create-race");
      const studentCreate = makeStudentService().create(fixture.student, {
        organizationId: fixture.organizationId,
      });
      const adminCreate = makeAdminApplicationService().create(fixture.admin, {
        studentId: fixture.studentId,
        organizationId: fixture.organizationId,
      });
      const results = await Promise.allSettled([studentCreate, adminCreate]);
      const winners = results.filter((result) => result.status === "fulfilled");
      const losers = results.filter((result) => result.status === "rejected");
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      if (winners[0]?.status === "fulfilled") trackApp(winners[0].value.id);
      const rows = await query<{ count: number }>(
        `SELECT count(*)::int AS count FROM attachment_applications WHERE "studentId" = $1`,
        fixture.studentId,
      );
      expect(rows[0]?.count).toBe(1);
    });

    it("holds the organization FOR SHARE lock while student creation races suspension", async () => {
      const fixture = await makeLifecycleFixtures("create-suspend-race");
      const acquired = deferred();
      const release = deferred();
      const createService = makeStudentService(
        new PausingStudentApplicationRepository(acquired.resolve, release.promise),
      );
      const createPromise = createService.create(fixture.student, {
        organizationId: fixture.organizationId,
      });
      await acquired.promise;

      const suspensionAttempted = deferred();
      const organizationService = new OrganizationService({
        repo: new SignalingOrganizationRepository(suspensionAttempted.resolve),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
      });
      const suspendPromise = organizationService.suspend(fixture.admin, fixture.organizationId, {
        reason: "Integration race",
      });
      await suspensionAttempted.promise;
      release.resolve();

      const [created] = await Promise.all([createPromise, suspendPromise]);
      trackApp(created.id);
      const rows = await query<{ appStatus: string; organizationStatus: string }>(
        `SELECT a.status::text AS "appStatus", o.status::text AS "organizationStatus"
           FROM attachment_applications a
           JOIN organizations o ON o.id = a."organizationId"
          WHERE a.id = $1`,
        created.id,
      );
      expect(rows[0]).toEqual({ appStatus: "DRAFT", organizationStatus: "SUSPENDED" });
    });

    it("holds the student FOR SHARE lock while Admin creation races deactivation", async () => {
      const fixture = await makeLifecycleFixtures("admin-deactivate-race");
      const acquired = deferred();
      const release = deferred();
      const createService = makeAdminApplicationService(
        new PausingAdminApplicationRepository(acquired.resolve, release.promise),
      );
      const createPromise = createService.create(fixture.admin, {
        studentId: fixture.studentId,
        organizationId: fixture.organizationId,
      });
      await acquired.promise;

      const deactivationAttempted = deferred();
      const deactivationService = makeDeactivationService(
        new SignalingDeactivationRepository(deactivationAttempted.resolve),
      );
      const deactivatePromise = deactivationService.deactivate(fixture.admin, fixture.studentUserId);
      await deactivationAttempted.promise;
      release.resolve();

      const created = await createPromise;
      trackApp(created.id);
      await deactivatePromise;
      const rows = await query<{ appStatus: string; userStatus: string }>(
        `SELECT a.status::text AS "appStatus", u.status::text AS "userStatus"
           FROM attachment_applications a
           JOIN student_profiles s ON s.id = a."studentId"
           JOIN users u ON u.id = s."userId"
          WHERE a.id = $1`,
        created.id,
      );
      expect(rows[0]).toEqual({ appStatus: "ADMIN_CREATED", userStatus: "DEACTIVATED" });
    });

    it.each(["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"] as const)(
      "blocks a new application while the student has a %s attachment",
      async (status) => {
        const fixture = await makeLifecycleFixtures(`attachment-gate-${status}`);
        const accepted = await createAccepted(fixture);
        if (status !== "CONFIRMED") {
          await prisma.attachment.update({
            where: { id: accepted.attachmentId },
            data: { status },
          });
        }
        await expect(createDraft(fixture)).rejects.toMatchObject({ status: 409 });
      },
    );

    it("allows exactly one winner for concurrent double-submit", async () => {
      const fixture = await makeLifecycleFixtures("double-submit");
      const id = await createDraft(fixture);
      const results = await Promise.allSettled([
        makeStudentService().submit(fixture.student, id),
        makeStudentService().submit(fixture.student, id),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await query<{ status: string }>(
        `SELECT status::text AS status FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]?.status).toBe("UNDER_REVIEW");
    });

    it("serializes submit versus student cancel using the existing cancellable-state policy", async () => {
      const fixture = await makeLifecycleFixtures("submit-cancel-race");
      const id = await createDraft(fixture);
      const results = await Promise.allSettled([
        makeStudentService().submit(fixture.student, id),
        makeStudentService().cancel(fixture.student, id, { reason: "Student withdrew" }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
      expect(results.filter((result) => result.status === "fulfilled").length).toBeLessThanOrEqual(2);
      const rows = await query<{ status: string; cancelledAt: Date | null; cancelledById: string | null }>(
        `SELECT status::text AS status, "cancelledAt", "cancelledById"
           FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]).toMatchObject({
        status: "CANCELLED",
        cancelledById: fixture.studentUserId,
      });
      expect(rows[0]?.cancelledAt).toBeInstanceOf(Date);
      const actions = (await auditFor(id)).map((row) => row.action);
      expect(actions).toContain("APPLICATION_CANCELLED");
      expect(actions).toContain("APPLICATION_CREATED");
      expect(actions.filter((action) => action === "APPLICATION_SUBMITTED").length).toBeLessThanOrEqual(1);
    });

    it("allows exactly one winner for approve versus reject", async () => {
      const fixture = await makeLifecycleFixtures("approve-reject-race");
      const id = await createDraft(fixture);
      await makeStudentService().submit(fixture.student, id);
      const results = await Promise.allSettled([
        makeAdminApplicationService().approve(fixture.admin, id),
        makeAdminApplicationService().reject(fixture.admin, id, { reason: "Not eligible" }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await query<{ status: string }>(
        `SELECT status::text AS status FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(["APPROVED", "REJECTED"]).toContain(rows[0]?.status);
    });

    it("allows exactly one winner for double approval", async () => {
      const fixture = await makeLifecycleFixtures("double-approve");
      const id = await createDraft(fixture);
      await makeStudentService().submit(fixture.student, id);
      const results = await Promise.allSettled([
        makeAdminApplicationService().approve(fixture.admin, id),
        makeAdminApplicationService().approve(fixture.admin, id),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await query<{ status: string }>(
        `SELECT status::text AS status FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]?.status).toBe("APPROVED");
    });

    it("serializes approval versus student cancellation without changing O-4 cancellation rules", async () => {
      const fixture = await makeLifecycleFixtures("approve-cancel-race");
      const id = await createDraft(fixture);
      await makeStudentService().submit(fixture.student, id);
      const results = await Promise.allSettled([
        makeAdminApplicationService().approve(fixture.admin, id),
        makeStudentService().cancel(fixture.student, id, { reason: "Student withdrew" }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
      expect(results.filter((result) => result.status === "fulfilled").length).toBeLessThanOrEqual(2);
      const rows = await query<{ status: string; cancelledById: string | null; cancelledAt: Date | null }>(
        `SELECT status::text AS status, "cancelledById", "cancelledAt"
           FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]).toMatchObject({ status: "CANCELLED", cancelledById: fixture.studentUserId });
      expect(rows[0]?.cancelledAt).toBeInstanceOf(Date);
      const actions = (await auditFor(id)).map((row) => row.action);
      expect(actions).toContain("APPLICATION_CANCELLED");
      expect(actions).toContain("APPLICATION_SUBMITTED");
      expect(actions.filter((action) => action === "APPLICATION_APPROVED").length).toBeLessThanOrEqual(1);
    });

    it("uses database-clock timestamps and satisfies lifecycle CHECKs through admin acknowledgement, review, claim, decline and cancel", async () => {
      const fixture = await makeLifecycleFixtures("db-clock-checks");
      const before = await dbNow();
      const adminCreated = await makeAdminApplicationService().create(fixture.admin, {
        studentId: fixture.studentId,
        organizationId: fixture.organizationId,
      });
      trackApp(adminCreated.id);
      await makeStudentService().acknowledge(fixture.student, adminCreated.id);
      await makeAdminApplicationService().approve(fixture.admin, adminCreated.id);
      await makeOrgApplicationService().claim(fixture.supervisor, adminCreated.id);
      await makeOrgApplicationService().decline(fixture.supervisor, adminCreated.id, {
        reason: "Position no longer available",
      });
      const after = await dbNow();
      const rows = await query<{
        status: string;
        createdAt: Date;
        studentAcknowledgedAt: Date;
        reviewedAt: Date;
        claimedAt: Date;
        declinedAt: Date;
        declineReason: string;
      }>(
        `SELECT status::text AS status, "createdAt", "studentAcknowledgedAt",
                "reviewedAt", "claimedAt", "declinedAt", "declineReason"
           FROM attachment_applications WHERE id = $1`,
        adminCreated.id,
      );
      expect(rows[0]).toMatchObject({ status: "DECLINED", declineReason: "Position no longer available" });
      for (const timestamp of [
        rows[0]?.createdAt,
        rows[0]?.studentAcknowledgedAt,
        rows[0]?.reviewedAt,
        rows[0]?.claimedAt,
        rows[0]?.declinedAt,
      ]) {
        expect(timestamp).toBeInstanceOf(Date);
        expect(timestamp!.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1_000);
        expect(timestamp!.getTime()).toBeLessThanOrEqual(after.getTime() + 1_000);
      }
      const declineAudit = (await auditFor(adminCreated.id)).find((row) => row.action === "APPLICATION_DECLINED");
      expect(declineAudit?.metadata).not.toHaveProperty("reason");

      const cancelId = await createDraft(fixture);
      const cancelBefore = await dbNow();
      await makeStudentService().cancel(fixture.student, cancelId, { reason: "Withdrawn" });
      const cancelAfter = await dbNow();
      const cancellation = await query<{ status: string; cancelledAt: Date; cancelledById: string }>(
        `SELECT status::text AS status, "cancelledAt", "cancelledById"
           FROM attachment_applications WHERE id = $1`,
        cancelId,
      );
      expect(cancellation[0]).toMatchObject({ status: "CANCELLED", cancelledById: fixture.studentUserId });
      expect(cancellation[0]?.cancelledAt.getTime()).toBeGreaterThanOrEqual(cancelBefore.getTime() - 1_000);
      expect(cancellation[0]?.cancelledAt.getTime()).toBeLessThanOrEqual(cancelAfter.getTime() + 1_000);
    });

    it("rolls back a status change when an application audit insert fails", async () => {
      const fixture = await makeLifecycleFixtures("audit-rollback");
      const id = await createDraft(fixture);
      await makeStudentService().submit(fixture.student, id);
      const failingAudit = {
        record: async () => {
          throw new Error("forced audit failure");
        },
      };
      await expect(makeAdminApplicationService(undefined, failingAudit).approve(fixture.admin, id)).rejects.toThrow(
        "forced audit failure",
      );
      const rows = await query<{ status: string; reviewedAt: Date | null }>(
        `SELECT status::text AS status, "reviewedAt" FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]).toEqual({ status: "UNDER_REVIEW", reviewedAt: null });
      expect((await auditFor(id)).map((row) => row.action)).not.toContain("APPLICATION_APPROVED");
    });

    it("allows exactly one supervisor to claim an approved application", async () => {
      const fixture = await makeLifecycleFixtures("claim-race");
      const id = await createDraft(fixture);
      await submitAndApprove(fixture, id);
      const results = await Promise.allSettled([
        makeOrgApplicationService().claim(fixture.supervisor, id),
        makeOrgApplicationService().claim(fixture.colleague, id),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await query<{ status: string; claimedBySupervisorId: string | null }>(
        `SELECT status::text AS status, "claimedBySupervisorId"
           FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]?.status).toBe("CLAIMED");
      expect([fixture.supervisorProfileId, fixture.colleagueProfileId]).toContain(rows[0]?.claimedBySupervisorId);
      expect((await auditFor(id)).filter((row) => row.action === "APPLICATION_CLAIMED")).toHaveLength(1);
    });

    it("serializes claim versus Admin cancel to one or two legal outcomes", async () => {
      const fixture = await makeLifecycleFixtures("claim-cancel-race");
      const id = await createDraft(fixture);
      await submitAndApprove(fixture, id);
      const results = await Promise.allSettled([
        makeOrgApplicationService().claim(fixture.supervisor, id),
        makeAdminApplicationService().cancel(fixture.admin, id, { reason: "Duplicate application" }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
      expect(results.filter((result) => result.status === "fulfilled").length).toBeLessThanOrEqual(2);
      const rows = await query<{ status: string; cancelledById: string | null; cancelledAt: Date | null }>(
        `SELECT status::text AS status, "cancelledById", "cancelledAt"
           FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]?.status).toBe("CANCELLED");
      expect(rows[0]?.cancelledById).toBe(fixture.adminId);
      expect(rows[0]?.cancelledAt).toBeInstanceOf(Date);
      const actions = (await auditFor(id)).map((row) => row.action);
      expect(actions).toContain("APPLICATION_CANCELLED");
      expect(actions.filter((action) => action === "APPLICATION_CLAIMED").length).toBeLessThanOrEqual(1);
    });

    it("holds the organization FOR SHARE lock while claim races suspension", async () => {
      const fixture = await makeLifecycleFixtures("claim-suspend-race");
      const id = await createDraft(fixture);
      await submitAndApprove(fixture, id);
      const acquired = deferred();
      const release = deferred();
      const claimService = makeOrgApplicationService(
        new PausingOrgApplicationRepository(acquired.resolve, release.promise),
      );
      const claimPromise = claimService.claim(fixture.supervisor, id);
      await acquired.promise;

      const suspensionAttempted = deferred();
      const organizationService = new OrganizationService({
        repo: new SignalingOrganizationRepository(suspensionAttempted.resolve),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
      });
      const suspendPromise = organizationService.suspend(fixture.admin, fixture.organizationId, {
        reason: "Integration race",
      });
      await suspensionAttempted.promise;
      release.resolve();

      await Promise.all([claimPromise, suspendPromise]);
      const rows = await query<{ status: string; appStatus: string }>(
        `SELECT o.status::text AS status, a.status::text AS "appStatus"
           FROM organizations o JOIN attachment_applications a ON a."organizationId" = o.id
          WHERE a.id = $1`,
        id,
      );
      expect(rows[0]).toEqual({ status: "SUSPENDED", appStatus: "CLAIMED" });
    });

    it("creates a CONFIRMED attachment, ACCEPTED status and both audit rows atomically", async () => {
      const fixture = await makeLifecycleFixtures("accept-atomic");
      const id = await createClaimed(fixture);
      const now = await dbNow();
      const startDate = utcDay(now);
      const endDate = addMonthsUtc(startDate, 6);
      const before = await dbNow();
      const accepted = await makeOrgApplicationService().accept(fixture.supervisor, id, {
        startDate,
        endDate,
      });
      const after = await dbNow();
      expect(accepted.status).toBe("ACCEPTED");
      expect(accepted.attachmentId).toBeTruthy();

      const rows = await query<{
        status: string;
        appStatus: string;
        startDate: Date;
        endDate: Date;
        createdAt: Date;
        reportingPeriodLengthDays: number;
      }>(
        `SELECT a.status::text AS status, app.status::text AS "appStatus",
                a."startDate", a."endDate", a."createdAt", a."reportingPeriodLengthDays"
           FROM attachments a JOIN attachment_applications app ON app.id = a."applicationId"
          WHERE app.id = $1`,
        id,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "CONFIRMED", appStatus: "ACCEPTED" });
      expect(rows[0]?.startDate.toISOString().slice(0, 10)).toBe(startDate.toISOString().slice(0, 10));
      expect(rows[0]?.endDate.toISOString().slice(0, 10)).toBe(endDate.toISOString().slice(0, 10));
      expect(rows[0]?.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1_000);
      expect(rows[0]?.createdAt.getTime()).toBeLessThanOrEqual(after.getTime() + 1_000);
      const appAudits = (await auditFor(id)).map((row) => row.action);
      const attachmentAudits = await auditFor(accepted.attachmentId!);
      expect(appAudits.filter((action) => action === "APPLICATION_ACCEPTED")).toHaveLength(1);
      expect(attachmentAudits.map((row) => row.action)).toEqual(["ATTACHMENT_CREATED"]);
    });

    it("rolls back the attachment and acceptance status when either acceptance audit write fails", async () => {
      const fixture = await makeLifecycleFixtures("accept-audit-rollback");
      const id = await createClaimed(fixture);
      const now = await dbNow();
      const failingAudit: Pick<PrismaAuditRepository, "record"> = {
        record: async (_tx: Tx, event: AuditEvent) => {
          if (event.action === "ATTACHMENT_CREATED") throw new Error("forced attachment audit failure");
          return new PrismaAuditRepository().record(_tx, event);
        },
      };
      await expect(
        makeOrgApplicationService(undefined, failingAudit).accept(fixture.supervisor, id, {
          startDate: utcDay(now),
          endDate: addMonthsUtc(utcDay(now), 6),
        }),
      ).rejects.toThrow("forced attachment audit failure");
      const rows = await query<{ status: string; attachments: number }>(
        `SELECT app.status::text AS status, count(a.id)::int AS attachments
           FROM attachment_applications app
           LEFT JOIN attachments a ON a."applicationId" = app.id
          WHERE app.id = $1 GROUP BY app.status`,
        id,
      );
      expect(rows[0]).toEqual({ status: "CLAIMED", attachments: 0 });
      expect((await auditFor(id)).map((row) => row.action)).not.toContain("APPLICATION_ACCEPTED");
    });

    it("creates only one attachment under concurrent accepts for one application", async () => {
      const fixture = await makeLifecycleFixtures("double-accept");
      const id = await createClaimed(fixture);
      const now = await dbNow();
      const startDate = utcDay(now);
      const endDate = addMonthsUtc(startDate, 6);
      const results = await Promise.allSettled([
        makeOrgApplicationService().accept(fixture.supervisor, id, { startDate, endDate }),
        makeOrgApplicationService().accept(fixture.supervisor, id, { startDate, endDate }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await query<{ status: string; attachments: number }>(
        `SELECT app.status::text AS status, count(a.id)::int AS attachments
           FROM attachment_applications app
           LEFT JOIN attachments a ON a."applicationId" = app.id
          WHERE app.id = $1 GROUP BY app.status`,
        id,
      );
      expect(rows[0]).toEqual({ status: "ACCEPTED", attachments: 1 });
      expect((await auditFor(id)).filter((row) => row.action === "APPLICATION_ACCEPTED")).toHaveLength(1);
    });

    it("allows exactly one winner for accept versus decline", async () => {
      const fixture = await makeLifecycleFixtures("accept-decline-race");
      const id = await createClaimed(fixture);
      const now = await dbNow();
      const results = await Promise.allSettled([
        makeOrgApplicationService().accept(fixture.supervisor, id, {
          startDate: utcDay(now),
          endDate: addMonthsUtc(utcDay(now), 6),
        }),
        makeOrgApplicationService().decline(fixture.supervisor, id, {
          reason: "Position no longer available",
        }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await query<{ status: string; declinedAt: Date | null; attachments: number }>(
        `SELECT app.status::text AS status, app."declinedAt", count(a.id)::int AS attachments
           FROM attachment_applications app
           LEFT JOIN attachments a ON a."applicationId" = app.id
          WHERE app.id = $1 GROUP BY app.id`,
        id,
      );
      expect(["ACCEPTED", "DECLINED"]).toContain(rows[0]?.status);
      expect(rows[0]?.attachments).toBe(rows[0]?.status === "ACCEPTED" ? 1 : 0);
      expect(rows[0]?.declinedAt instanceof Date).toBe(rows[0]?.status === "DECLINED");
    });

    it("allows exactly one winner for accept versus Admin cancel", async () => {
      const fixture = await makeLifecycleFixtures("accept-cancel-race");
      const id = await createClaimed(fixture);
      const now = await dbNow();
      const results = await Promise.allSettled([
        makeOrgApplicationService().accept(fixture.supervisor, id, {
          startDate: utcDay(now),
          endDate: addMonthsUtc(utcDay(now), 6),
        }),
        makeAdminApplicationService().cancel(fixture.admin, id, { reason: "Duplicate application" }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await query<{ status: string; attachments: number; cancelledAt: Date | null }>(
        `SELECT app.status::text AS status, app."cancelledAt", count(a.id)::int AS attachments
           FROM attachment_applications app
           LEFT JOIN attachments a ON a."applicationId" = app.id
          WHERE app.id = $1 GROUP BY app.id`,
        id,
      );
      expect(["ACCEPTED", "CANCELLED"]).toContain(rows[0]?.status);
      expect(rows[0]?.attachments).toBe(rows[0]?.status === "ACCEPTED" ? 1 : 0);
      expect(rows[0]?.cancelledAt instanceof Date).toBe(rows[0]?.status === "CANCELLED");
    });

    it("holds the organization FOR SHARE lock while accept races suspension", async () => {
      const fixture = await makeLifecycleFixtures("accept-suspend-race");
      const id = await createClaimed(fixture);
      const acquired = deferred();
      const release = deferred();
      const acceptService = makeOrgApplicationService(
        new PausingOrgApplicationRepository(acquired.resolve, release.promise),
      );
      const now = await dbNow();
      const acceptPromise = acceptService.accept(fixture.supervisor, id, {
        startDate: utcDay(now),
        endDate: addMonthsUtc(utcDay(now), 6),
      });
      await acquired.promise;

      const suspensionAttempted = deferred();
      const organizationService = new OrganizationService({
        repo: new SignalingOrganizationRepository(suspensionAttempted.resolve),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 }),
      });
      const suspendPromise = organizationService.suspend(fixture.admin, fixture.organizationId, {
        reason: "Integration race",
      });
      await suspensionAttempted.promise;
      release.resolve();

      await Promise.all([acceptPromise, suspendPromise]);
      const rows = await query<{ organizationStatus: string; applicationStatus: string; attachments: number }>(
        `SELECT o.status::text AS "organizationStatus", app.status::text AS "applicationStatus",
                count(a.id)::int AS attachments
           FROM attachment_applications app
           JOIN organizations o ON o.id = app."organizationId"
           LEFT JOIN attachments a ON a."applicationId" = app.id
          WHERE app.id = $1 GROUP BY o.status, app.status`,
        id,
      );
      expect(rows[0]).toEqual({
        organizationStatus: "SUSPENDED",
        applicationStatus: "ACCEPTED",
        attachments: 1,
      });
    });

    it("snapshots reportingPeriodLengthDays when the attachment is accepted", async () => {
      const fixture = await makeLifecycleFixtures("reporting-snapshot");
      const id = await createClaimed(fixture);
      const original = await prisma.reportingScheduleConfig.findUniqueOrThrow({
        where: { id: 1 },
        select: { periodLengthDays: true },
      });
      reportingSchedulePeriodLengthDays = original.periodLengthDays;
      try {
        await prisma.reportingScheduleConfig.update({
          where: { id: 1 },
          data: { periodLengthDays: 11 },
        });
        const now = await dbNow();
        const accepted = await makeOrgApplicationService().accept(fixture.supervisor, id, {
          startDate: utcDay(now),
          endDate: addMonthsUtc(utcDay(now), 6),
        });
        if (!accepted.attachmentId) throw new Error("Acceptance did not return an attachment id.");
        await prisma.reportingScheduleConfig.update({
          where: { id: 1 },
          data: { periodLengthDays: 19 },
        });
        const attachment = await prisma.attachment.findUniqueOrThrow({
          where: { id: accepted.attachmentId },
          select: { reportingPeriodLengthDays: true },
        });
        expect(attachment.reportingPeriodLengthDays).toBe(11);
      } finally {
        await prisma.reportingScheduleConfig.update({
          where: { id: 1 },
          data: { periodLengthDays: original.periodLengthDays },
        });
        reportingSchedulePeriodLengthDays = null;
      }
    });

    it("uses the database clock for both date boundaries at acceptance", async () => {
      const fixture = await makeLifecycleFixtures("accept-date-boundaries");
      const id = await createClaimed(fixture);
      const today = utcDay(await dbNow());
      const yesterday = new Date(today.getTime() - 86_400_000);
      await expect(
        makeOrgApplicationService().accept(fixture.supervisor, id, {
          startDate: yesterday,
          endDate: addMonthsUtc(yesterday, 6),
        }),
      ).rejects.toMatchObject({ status: 400 });

      const maximumEndDate = addMonthsUtc(today, 12);
      const accepted = await makeOrgApplicationService().accept(fixture.supervisor, id, {
        startDate: today,
        endDate: maximumEndDate,
      });
      expect(accepted.status).toBe("ACCEPTED");
      const stored = await prisma.attachment.findUniqueOrThrow({
        where: { applicationId: id },
        select: { startDate: true, endDate: true },
      });
      expect(stored.startDate.toISOString().slice(0, 10)).toBe(today.toISOString().slice(0, 10));
      expect(stored.endDate.toISOString().slice(0, 10)).toBe(maximumEndDate.toISOString().slice(0, 10));
    });

    it("declines with a database timestamp and never places the reason in the audit metadata", async () => {
      const fixture = await makeLifecycleFixtures("decline-record");
      const id = await createClaimed(fixture);
      const before = await dbNow();
      await makeOrgApplicationService().decline(fixture.supervisor, id, {
        reason: "Position no longer available",
      });
      const after = await dbNow();
      const rows = await query<{ status: string; declinedAt: Date; declineReason: string }>(
        `SELECT status::text AS status, "declinedAt", "declineReason"
           FROM attachment_applications WHERE id = $1`,
        id,
      );
      expect(rows[0]).toMatchObject({
        status: "DECLINED",
        declineReason: "Position no longer available",
      });
      expect(rows[0]?.declinedAt.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1_000);
      expect(rows[0]?.declinedAt.getTime()).toBeLessThanOrEqual(after.getTime() + 1_000);
      const audit = (await auditFor(id)).find((row) => row.action === "APPLICATION_DECLINED");
      expect(audit?.metadata).not.toHaveProperty("reason");
      expect(JSON.stringify(audit?.metadata)).not.toContain("Position no longer available");
    });

    it("blocks another student application after acceptance creates a CONFIRMED attachment", async () => {
      const fixture = await makeLifecycleFixtures("confirmed-blocks-create");
      await createAccepted(fixture);
      await expect(createDraft(fixture)).rejects.toMatchObject({ status: 409 });
    });

    it("returns 404 for colleague claims, other organizations and unreviewed applications over HTTP", async () => {
      const fixture = await makeLifecycleFixtures("visibility");
      const colleagueClaimId = await createDraft(fixture);
      await submitAndApprove(fixture, colleagueClaimId);
      await makeOrgApplicationService().claim(fixture.colleague, colleagueClaimId);

      const unreviewedStudent = await extraStudent("visibility-unreviewed");
      const unreviewed = await makeStudentService().create(unreviewedStudent.actor, {
        organizationId: fixture.organizationId,
      });
      trackApp(unreviewed.id);

      const visibleStudent = await extraStudent("visibility-visible");
      const visible = await makeStudentService().create(visibleStudent.actor, {
        organizationId: fixture.organizationId,
      });
      trackApp(visible.id);
      await makeStudentService().submit(visibleStudent.actor, visible.id);
      await makeAdminApplicationService().approve(fixture.admin, visible.id);

      const other = await makeLifecycleFixtures("visibility-other-org");
      const otherOrgApplication = await createDraft(other);
      await submitAndApprove(other, otherOrgApplication);

      const app = express();
      const authenticate: RequestHandler = (req, _res, next) => {
        req.actor = fixture.supervisor;
        next();
      };
      app.use(
        "/applications",
        createApplicationOrgRouter(
          makeOrgApplicationService(),
          authenticate,
          requireRole("ORGANIZATION_SUPERVISOR"),
        ),
      );
      app.use(errorHandler);

      await request(app).get(`/applications/${colleagueClaimId}`).expect(404);
      await request(app).get(`/applications/${unreviewed.id}`).expect(404);
      await request(app).get(`/applications/${otherOrgApplication}`).expect(404);
      const response = await request(app).get(`/applications/${visible.id}`).expect(200);
      expect(Object.keys(response.body.student).sort()).toEqual(
        ["name", "university", "course", "yearOfStudy"].sort(),
      );
      expect(response.body.student).toEqual({
        name: expect.any(String),
        university: "Integration University",
        course: "Information Technology",
        yearOfStudy: 3,
      });
    });
  },
);
