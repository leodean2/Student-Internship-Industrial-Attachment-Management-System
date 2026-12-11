/**
 * Organization supervisor invitation integration tests.
 *
 * Guards: TEST_DATABASE_URL, RUN_INVITATION_MANAGEMENT_INTEGRATION=true,
 *         OUTBOX_TEST_DB_DISPOSABLE=true, NEON_BRANCH != production, DB = test_db.
 *
 * Five PostgreSQL cases:
 *   1. organizationId is written and read back; findByTokenHash returns both roles.
 *   2. Profile creation is atomic: a failure leaves no user, role, or profile.
 *   3. UNIQUE(userId, organizationId) constraint holds.
 *   4. University invitations still work end to end.
 *   5. FOR SHARE / FOR UPDATE lock: a suspend racing a create/accept resolves consistently.
 */
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import {
  PrismaInvitationOrganizationGateway,
  type InvitationOrganizationGateway,
} from "../../src/modules/invitations/invitation-organization.gateway";
import { PrismaInvitationRepository } from "../../src/modules/invitations/invitation.repository";
import { InvitationService, type InvitationServiceDeps } from "../../src/modules/invitations/invitation.service";
import { PrismaOrganizationRepository } from "../../src/modules/organization/organization.repository";
import { OrganizationService } from "../../src/modules/organization/organization.service";
import { PrismaOutboxRepository } from "../../src/modules/outbox/outbox.repository";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_INVITATION_MANAGEMENT_INTEGRATION === "true";
const disposableConfirmed = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const email = (label: string) => `org-sup-inv-${run}-${label}@example.test`;

const invitationIds: string[] = [];
const userIds: string[] = [];
const orgIds: string[] = [];
const adminId = randomUUID();
const adminActor: ActorContext = {
  userId: adminId,
  status: "ACTIVE",
  roles: new Set(["ADMIN"]),
  profileIds: { organizationSupervisor: [] },
};
const acceptPassword = "Integration-pass-1!";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((ok) => { resolve = ok; });
  return { promise, resolve };
}

describe.skipIf(!connectionString || !enabled || !disposableConfirmed)(
  "organization supervisor invitations on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    const query = <T>(sql: string, ...params: unknown[]) => prisma.$queryRawUnsafe<T[]>(sql, ...params);
    const execute = (sql: string, ...params: unknown[]) => prisma.$executeRawUnsafe(sql, ...params);

    function buildInvitationService(overrides: Partial<InvitationServiceDeps> = {}) {
      return new InvitationService({
        repo: new PrismaInvitationRepository(),
        audit: new PrismaAuditRepository(),
        outbox: new PrismaOutboxRepository(),
        appBaseUrl: "https://app.example.test",
        runTx: prismaTxRunner(prisma, { maxWait: 15_000, timeout: 30_000 }),
        ...overrides,
      });
    }

    function buildOrgService() {
      return new OrganizationService({
        repo: new PrismaOrganizationRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 15_000, timeout: 30_000 }),
      });
    }

    async function createActiveOrg(label: string): Promise<string> {
      const orgService = buildOrgService();
      const org = await orgService.create(adminActor, { name: `Org ${label} ${run}` });
      orgIds.push(org.id);
      await orgService.approve(adminActor, org.id);
      await orgService.activate(adminActor, org.id);
      return org.id;
    }

    async function createApprovedOrg(label: string): Promise<string> {
      const orgService = buildOrgService();
      const org = await orgService.create(adminActor, { name: `Approved Org ${label} ${run}` });
      orgIds.push(org.id);
      await orgService.approve(adminActor, org.id);
      return org.id;
    }

    async function getAcceptToken(invitationId: string): Promise<string> {
      const [outbox] = await query<{ payload: { acceptanceUrl: string } }>(
        `SELECT o.payload
         FROM invitations i
         JOIN email_outbox o ON o."idempotencyKey" = 'invitation-created:' || i."tokenHash"
         WHERE i.id = $1`,
        invitationId,
      );
      if (!outbox) throw new Error("Invitation outbox row was not created.");
      const token = new URL(outbox.payload.acceptanceUrl).searchParams.get("token");
      if (!token) throw new Error("Acceptance URL contained no token.");
      return token;
    }

    beforeAll(async () => {
      if (!connectionString) return;
      if (!enabled || !disposableConfirmed) {
        throw new Error("Set RUN_INVITATION_MANAGEMENT_INTEGRATION=true and OUTBOX_TEST_DB_DISPOSABLE=true.");
      }
      if (process.env.NEON_BRANCH === "production") {
        throw new Error("Refusing organization supervisor invitation integration tests on production.");
      }
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db") {
        throw new Error("Refusing to run outside test_db.");
      }
      target.searchParams.set("application_name", `org-sup-inv-${run}`);
      prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString(), max: 6 }) });
      await execute(
        `INSERT INTO users (id, email, "passwordHash", name, status, "updatedAt")
         VALUES ($1, $2, 'integration-only', 'Integration Admin', 'ACTIVE', now())`,
        adminId,
        email("admin"),
      );
      await execute(
        `INSERT INTO user_roles (id, "userId", role) VALUES ($1, $2, 'ADMIN'::"UserRoleName")`,
        randomUUID(),
        adminId,
      );
    }, 60_000);

    afterAll(async () => {
      if (!prisma) return;
      // Invitation rows own outbox, audit, supervisor profiles, and accepted users.
      if (invitationIds.length > 0) {
        await execute(`DELETE FROM audit_logs WHERE "targetId" = ANY($1::text[])`, invitationIds);
        await execute(`DELETE FROM email_outbox WHERE "idempotencyKey" LIKE 'invitation-created:%'`);
        await execute(`DELETE FROM invitations WHERE id = ANY($1::text[])`, invitationIds);
      }
      if (userIds.length > 0) {
        await execute(`DELETE FROM organization_supervisor_profiles WHERE "userId" = ANY($1::text[])`, userIds);
        await execute(`DELETE FROM university_supervisor_profiles WHERE "userId" = ANY($1::text[])`, userIds);
        await execute(`DELETE FROM user_roles WHERE "userId" = ANY($1::text[])`, userIds);
        await execute(`DELETE FROM audit_logs WHERE "actorUserId" = ANY($1::text[])`, userIds);
        await execute(`DELETE FROM users WHERE id = ANY($1::text[])`, userIds);
      }
      if (orgIds.length > 0) {
        await execute(`DELETE FROM audit_logs WHERE "targetId" = ANY($1::text[])`, orgIds);
        await execute(`DELETE FROM organizations WHERE id = ANY($1::text[])`, orgIds);
      }
      await execute(`DELETE FROM audit_logs WHERE "actorUserId" = $1`, adminId);
      await execute(`DELETE FROM user_roles WHERE "userId" = $1`, adminId);
      await execute(`DELETE FROM users WHERE id = $1`, adminId);
      await prisma.$disconnect();
    });

    // ── Case 1: organizationId round-trip; both roles accepted by findByTokenHash ──

    it("writes organizationId to the invitation row and reads it back through the token", async () => {
      const service = buildInvitationService();
      const orgId = await createActiveOrg("roundtrip");

      const created = await service.create(adminActor, {
        email: email("roundtrip"),
        role: "ORGANIZATION_SUPERVISOR",
        organizationId: orgId,
      });
      invitationIds.push(created.invitationId);

      const [row] = await query<{ organizationId: string | null; role: string }>(
        `SELECT "organizationId", role::text AS role FROM invitations WHERE id = $1`,
        created.invitationId,
      );
      expect(row?.organizationId).toBe(orgId);
      expect(row?.role).toBe("ORGANIZATION_SUPERVISOR");

      const token = await getAcceptToken(created.invitationId);
      const accepted = await service.accept({
        token,
        password: acceptPassword,
        name: "Roundtrip Supervisor",
        staffId: null,
        title: null,
        ip: "10.0.0.1",
      });
      userIds.push(accepted.userId);

      expect(accepted.role).toBe("ORGANIZATION_SUPERVISOR");

      const [profile] = await query<{ organizationId: string }>(
        `SELECT "organizationId" FROM organization_supervisor_profiles WHERE "userId" = $1`,
        accepted.userId,
      );
      expect(profile?.organizationId).toBe(orgId);

      // University profiles table must have no row for this user.
      const [uniProfile] = await query<{ id: string }>(
        `SELECT id FROM university_supervisor_profiles WHERE "userId" = $1`,
        accepted.userId,
      );
      expect(uniProfile).toBeUndefined();

      // Audit metadata carries organizationId.
      const [audit] = await query<{ metadata: unknown }>(
        `SELECT metadata FROM audit_logs
         WHERE "targetId" = $1 AND action = 'INVITATION_ACCEPTED'`,
        created.invitationId,
      );
      expect((audit?.metadata as { organizationId?: string })?.organizationId).toBe(orgId);
    }, 30_000);

    // ── Case 2: profile creation is atomic ──

    it("rolls back the user and role when supervisor profile insert fails", async () => {
      const service = buildInvitationService();
      const orgId = await createActiveOrg("atomic");

      const created = await service.create(adminActor, {
        email: email("atomic"),
        role: "ORGANIZATION_SUPERVISOR",
        organizationId: orgId,
      });
      invitationIds.push(created.invitationId);
      const token = await getAcceptToken(created.invitationId);

      // Gateway that always fails on insertSupervisorProfile.
      const faultyGateway: InvitationOrganizationGateway = {
        lockForInvitation: (tx, id) => new PrismaInvitationOrganizationGateway().lockForInvitation(tx, id),
        insertSupervisorProfile: async () => { throw new Error("Simulated profile insert failure."); },
      };
      const faultyService = buildInvitationService({ organizations: faultyGateway });

      await expect(
        faultyService.accept({
          token,
          password: acceptPassword,
          name: "Atomic Supervisor",
          staffId: null,
          title: null,
          ip: "10.0.0.2",
        }),
      ).rejects.toThrow(/Simulated/);

      // No user, role, or profile row should exist for the target email.
      const [user] = await query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, email("atomic"));
      expect(user).toBeUndefined();
    }, 30_000);

    // ── Case 3: UNIQUE(userId, organizationId) constraint ──

    it("the UNIQUE(userId, organizationId) constraint prevents a duplicate supervisor profile", async () => {
      const orgId = await createActiveOrg("unique");

      // Insert a user and supervisor profile directly, then try to insert again for the same pair.
      const userId = randomUUID();
      userIds.push(userId);
      await execute(
        `INSERT INTO users (id, email, "passwordHash", name, status, "updatedAt")
         VALUES ($1, $2, 'x', 'Dup Supervisor', 'ACTIVE', now())`,
        userId,
        email("unique-dup-user"),
      );
      await execute(
        `INSERT INTO organization_supervisor_profiles (id, "userId", "organizationId") VALUES ($1, $2, $3)`,
        randomUUID(),
        userId,
        orgId,
      );

      await expect(
        execute(
          `INSERT INTO organization_supervisor_profiles (id, "userId", "organizationId") VALUES ($1, $2, $3)`,
          randomUUID(),
          userId,
          orgId,
        ),
      ).rejects.toThrow(); // unique violation
    }, 15_000);

    // ── Case 4: university invitations still work end to end ──

    it("creates and accepts a university supervisor invitation without touching organization tables", async () => {
      const service = buildInvitationService();

      const created = await service.create(adminActor, {
        email: email("university"),
        role: "UNIVERSITY_SUPERVISOR",
      });
      invitationIds.push(created.invitationId);

      expect(created.role).toBe("UNIVERSITY_SUPERVISOR");
      const [invRow] = await query<{ organizationId: string | null }>(
        `SELECT "organizationId" FROM invitations WHERE id = $1`,
        created.invitationId,
      );
      expect(invRow?.organizationId).toBeNull();

      const token = await getAcceptToken(created.invitationId);
      const accepted = await service.accept({
        token,
        password: acceptPassword,
        name: "University Supervisor",
        staffId: "STAFF-001",
        title: "Dr",
        ip: "10.0.0.3",
      });
      userIds.push(accepted.userId);

      expect(accepted.role).toBe("UNIVERSITY_SUPERVISOR");

      const [uniProfile] = await query<{ staffId: string | null; title: string | null }>(
        `SELECT "staffId", title FROM university_supervisor_profiles WHERE "userId" = $1`,
        accepted.userId,
      );
      expect(uniProfile?.staffId).toBe("STAFF-001");
      expect(uniProfile?.title).toBe("Dr");

      const [orgProfile] = await query<{ id: string }>(
        `SELECT id FROM organization_supervisor_profiles WHERE "userId" = $1`,
        accepted.userId,
      );
      expect(orgProfile).toBeUndefined();

      const [audit] = await query<{ metadata: unknown }>(
        `SELECT metadata FROM audit_logs
         WHERE "targetId" = $1 AND action = 'INVITATION_ACCEPTED'`,
        created.invitationId,
      );
      // University audit metadata must NOT include organizationId.
      expect((audit?.metadata as Record<string, unknown>)?.organizationId).toBeUndefined();
      expect((audit?.metadata as Record<string, unknown>)?.role).toBe("UNIVERSITY_SUPERVISOR");
    }, 30_000);

    // ── Case 5: FOR SHARE / FOR UPDATE lock — suspend races create or accept ──

    it("a suspend racing a create resolves to one consistent outcome", async () => {
      const service = buildInvitationService();
      const orgService = buildOrgService();
      const orgId = await createApprovedOrg("race-create");
      // Activate so it can be suspended.
      await orgService.activate(adminActor, orgId);

      const reachedLock = deferred();
      const releaseSuspend = deferred();

      // Gateway that pauses after acquiring the FOR SHARE lock,
      // so the suspend's FOR UPDATE must wait behind it.
      const pausingGateway: InvitationOrganizationGateway = {
        lockForInvitation: async (tx, id) => {
          const result = await new PrismaInvitationOrganizationGateway().lockForInvitation(tx, id);
          reachedLock.resolve();
          await releaseSuspend.promise;
          return result;
        },
        insertSupervisorProfile: (tx, data) =>
          new PrismaInvitationOrganizationGateway().insertSupervisorProfile(tx, data),
      };
      const pausingService = buildInvitationService({ organizations: pausingGateway });

      const createOp = pausingService.create(adminActor, {
        email: email("race-create"),
        role: "ORGANIZATION_SUPERVISOR",
        organizationId: orgId,
      }).then((inv) => { invitationIds.push(inv.invitationId); return inv; });

      // Wait for the create to hold the FOR SHARE lock, then fire the suspend.
      await reachedLock.promise;
      const suspendOp = orgService.suspend(adminActor, orgId, { reason: "Race test suspension" });

      // Release the create lock and settle both.
      releaseSuspend.resolve();
      const [createResult, suspendResult] = await Promise.allSettled([createOp, suspendOp]);

      // Both operations are individually valid; locking ensures the outcome is consistent:
      // either the invitation was created for an ACTIVE org and suspension came after,
      // or the suspension won and the create was rejected.
      const createOk = createResult.status === "fulfilled";
      const suspendOk = suspendResult.status === "fulfilled";

      if (createOk && suspendOk) {
        // Invitation exists, org is now SUSPENDED — consistent.
        const [inv] = await query<{ id: string }>(
          `SELECT id FROM invitations WHERE id = $1`,
          createResult.value.invitationId,
        );
        expect(inv).toBeDefined();
        const [org] = await query<{ status: string }>(
          `SELECT status::text AS status FROM organizations WHERE id = $1`,
          orgId,
        );
        expect(org?.status).toBe("SUSPENDED");
      } else if (!createOk && suspendOk) {
        // Create was blocked or rejected, org is SUSPENDED — consistent.
        const [org] = await query<{ status: string }>(
          `SELECT status::text AS status FROM organizations WHERE id = $1`,
          orgId,
        );
        expect(org?.status).toBe("SUSPENDED");
      } else if (createOk && !suspendOk) {
        // Invitation created, suspend failed — consistent (org may still be ACTIVE).
      } else {
        // Both failed — investigate; this should not happen under normal load.
        throw new Error(
          `Both operations failed: create=${String((createResult as PromiseRejectedResult).reason)}, ` +
          `suspend=${String((suspendResult as PromiseRejectedResult).reason)}`,
        );
      }
    }, 40_000);

    it("a suspend racing an accept resolves to one consistent outcome", async () => {
      const service = buildInvitationService();
      const orgService = buildOrgService();
      const orgId = await createActiveOrg("race-accept");

      // Create the invitation first with a plain service (no pause).
      const created = await service.create(adminActor, {
        email: email("race-accept"),
        role: "ORGANIZATION_SUPERVISOR",
        organizationId: orgId,
      });
      invitationIds.push(created.invitationId);
      const token = await getAcceptToken(created.invitationId);

      const reachedLock = deferred();
      const releaseSuspend = deferred();

      const pausingGateway: InvitationOrganizationGateway = {
        lockForInvitation: async (tx, id) => {
          const result = await new PrismaInvitationOrganizationGateway().lockForInvitation(tx, id);
          reachedLock.resolve();
          await releaseSuspend.promise;
          return result;
        },
        insertSupervisorProfile: (tx, data) =>
          new PrismaInvitationOrganizationGateway().insertSupervisorProfile(tx, data),
      };
      const pausingService = buildInvitationService({ organizations: pausingGateway });

      const acceptOp = pausingService.accept({
        token,
        password: acceptPassword,
        name: "Race Accept Supervisor",
        staffId: null,
        title: null,
        ip: "10.0.0.4",
      }).then((result) => { userIds.push(result.userId); return result; });

      await reachedLock.promise;
      const suspendOp = orgService.suspend(adminActor, orgId, { reason: "Race accept test" });

      releaseSuspend.resolve();
      const [acceptResult, suspendResult] = await Promise.allSettled([acceptOp, suspendOp]);

      const acceptOk = acceptResult.status === "fulfilled";
      const suspendOk = suspendResult.status === "fulfilled";

      if (acceptOk && suspendOk) {
        // User created, org now SUSPENDED — consistent.
        const [profile] = await query<{ id: string }>(
          `SELECT id FROM organization_supervisor_profiles WHERE "userId" = $1`,
          acceptResult.value.userId,
        );
        expect(profile).toBeDefined();
      } else if (!acceptOk && suspendOk) {
        // Accept blocked by suspension re-check — consistent.
        const [org] = await query<{ status: string }>(
          `SELECT status::text AS status FROM organizations WHERE id = $1`,
          orgId,
        );
        expect(org?.status).toBe("SUSPENDED");
        // No user row should have been created.
        const [user] = await query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, email("race-accept"));
        expect(user).toBeUndefined();
      } else if (acceptOk && !suspendOk) {
        // Accept won, suspend failed — consistent.
      } else {
        throw new Error(
          `Both operations failed: accept=${String((acceptResult as PromiseRejectedResult).reason)}, ` +
          `suspend=${String((suspendResult as PromiseRejectedResult).reason)}`,
        );
      }
    }, 40_000);
  },
);
