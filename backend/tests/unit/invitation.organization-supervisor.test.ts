import { describe, expect, it } from "vitest";
import type { OrganizationStatus } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent, AuditRepository } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { OutboxRepository } from "../../src/modules/outbox/outbox.repository";
import type { InvitationOrganizationGateway } from "../../src/modules/invitations/invitation-organization.gateway";
import type { InvitationRole } from "../../src/modules/invitations/invitation-roles";
import type { InvitationRepository, InvitationStatus } from "../../src/modules/invitations/invitation.repository";
import { InvitationService } from "../../src/modules/invitations/invitation.service";

const admin: ActorContext = {
  userId: "admin-1",
  status: "ACTIVE",
  roles: new Set(["ADMIN"]),
  profileIds: { organizationSupervisor: [] },
};
const student: ActorContext = {
  userId: "stu-1",
  status: "ACTIVE",
  roles: new Set(["STUDENT"]),
  profileIds: { organizationSupervisor: [] },
};
const EMAIL = "sam@acme.example.test";
const orgInput = { email: EMAIL, role: "ORGANIZATION_SUPERVISOR", organizationId: "org-1" };
const acceptInput = {
  token: "raw-token",
  password: "S3cure-passphrase!",
  name: "Sam Supervisor",
  staffId: null,
  title: null,
  ip: "10.0.0.1",
};

interface Options {
  /** null = the organization does not exist. */
  orgStatus?: OrganizationStatus | null;
  invitationRole?: InvitationRole;
  invitationOrganizationId?: string | null;
  lifecycleStatus?: InvitationStatus;
}

function build(options: Options = {}) {
  const world = {
    invitations: [] as Record<string, unknown>[],
    users: [] as string[],
    roles: [] as { userId: string; role: string }[],
    universityProfiles: [] as string[],
    organizationProfiles: [] as { userId: string; organizationId: string }[],
    outbox: [] as unknown[],
    audit: [] as AuditEvent[],
  };
  const calls: string[] = [];
  const role: InvitationRole = options.invitationRole ?? "ORGANIZATION_SUPERVISOR";
  const organizationId = options.invitationOrganizationId === undefined ? "org-1" : options.invitationOrganizationId;

  const repo: InvitationRepository = {
    accountExists: async () => false,
    findBlocking: async () => null,
    findByTokenHash: async () => ({ id: "inv-1", email: EMAIL, role, organizationId }),
    findEmailById: async () => EMAIL,
    findLifecycleForUpdate: async () => ({ status: options.lifecycleStatus ?? "PENDING", role, organizationId }),
    insertUser: async (_tx, data) => {
      calls.push("insertUser");
      world.users.push(data.id);
    },
    insertRole: async (_tx, data) => {
      calls.push("insertRole");
      world.roles.push({ userId: data.userId, role: data.role });
    },
    insertUniversitySupervisorProfile: async (_tx, data) => {
      calls.push("insertUniversityProfile");
      world.universityProfiles.push(data.userId);
    },
    claim: async () => true,
    cancel: async () => new Date("2026-11-07T10:00:00.000Z"),
    findMany: async () => [],
    count: async () => 0,
    findAdminById: async () => null,
    insert: async (_tx, data) => {
      calls.push("insert");
      world.invitations.push({ ...data });
      return { createdAt: new Date("2026-11-06T10:00:00.000Z"), expiresAt: new Date("2026-11-13T10:00:00.000Z") };
    },
  };
  const outbox: OutboxRepository = {
    enqueue: async (_tx, message) => {
      calls.push("outbox");
      world.outbox.push(message);
      return { created: true };
    },
  };
  const audit: AuditRepository = {
    record: async (_tx, event) => {
      calls.push("audit");
      world.audit.push(event);
    },
  };
  const organizations: InvitationOrganizationGateway = {
    lockForInvitation: async (_tx, id) => {
      calls.push(`orgLock:${id}`);
      const status = options.orgStatus === undefined ? "APPROVED" : options.orgStatus;
      return status === null ? null : { status };
    },
    insertSupervisorProfile: async (_tx, data) => {
      calls.push("insertOrganizationProfile");
      world.organizationProfiles.push({ userId: data.userId, organizationId: data.organizationId });
    },
  };
  const runTx: TxRunner = async (fn) => {
    calls.push("begin");
    const snapshot = structuredClone(world);
    try {
      const result = await fn(undefined as unknown as Tx);
      calls.push("commit");
      return result;
    } catch (error) {
      Object.assign(world, snapshot);
      calls.push("rollback");
      throw error;
    }
  };
  const service = new InvitationService({
    repo,
    audit,
    outbox,
    appBaseUrl: "https://app.example.test",
    runTx,
    acquireLock: async (_tx, key) => {
      calls.push(`lock:${key}`);
    },
    organizations,
    hashPassword: async () => "hashed",
  });
  return { service, world, calls };
}

describe("organization supervisor invitations: create", () => {
  it.each(["APPROVED", "ACTIVE"] as const)("invites a supervisor to a %s organization", async (status) => {
    const { service, world, calls } = build({ orgStatus: status });
    const created = await service.create(admin, orgInput);
    expect(created).toMatchObject({ email: EMAIL, role: "ORGANIZATION_SUPERVISOR" });
    expect(world.invitations[0]).toMatchObject({ role: "ORGANIZATION_SUPERVISOR", organizationId: "org-1" });
    expect(world.audit[0]).toMatchObject({
      action: "INVITATION_CREATED",
      metadata: { role: "ORGANIZATION_SUPERVISOR", organizationId: "org-1" },
    });
    // The organization is share-locked and checked before anything is written.
    expect(calls.indexOf("orgLock:org-1")).toBeGreaterThan(-1);
    expect(calls.indexOf("orgLock:org-1")).toBeLessThan(calls.indexOf("insert"));
  });

  it.each(["PROPOSED", "REJECTED", "SUSPENDED"] as const)(
    "refuses to invite a supervisor to a %s organization and writes nothing",
    async (status) => {
      const { service, world, calls } = build({ orgStatus: status });
      await expect(service.create(admin, orgInput)).rejects.toThrow(new RegExp(status));
      expect(world.invitations).toHaveLength(0);
      expect(world.outbox).toHaveLength(0);
      expect(calls).toContain("rollback");
    },
  );

  it("rejects an organization that does not exist", async () => {
    const { service, world } = build({ orgStatus: null });
    await expect(service.create(admin, orgInput)).rejects.toThrow();
    expect(world.invitations).toHaveLength(0);
  });

  it("requires an organization for organization supervisors and forbids one for university supervisors", async () => {
    const { service, world, calls } = build();
    await expect(
      service.create(admin, { email: EMAIL, role: "ORGANIZATION_SUPERVISOR" }),
    ).rejects.toThrow();
    await expect(
      service.create(admin, { email: EMAIL, role: "UNIVERSITY_SUPERVISOR", organizationId: "org-1" }),
    ).rejects.toThrow();
    await expect(service.create(admin, { email: EMAIL, role: "STUDENT" })).rejects.toThrow();
    expect(world.invitations).toHaveLength(0);
    expect(calls).not.toContain("begin"); // all rejected before a transaction opens
  });

  it("denies non-admin actors", async () => {
    const { service } = build();
    await expect(service.create(student, orgInput)).rejects.toThrow();
  });

  it("leaves university supervisor invitations unchanged", async () => {
    const { service, world, calls } = build({ invitationRole: "UNIVERSITY_SUPERVISOR", invitationOrganizationId: null });
    const created = await service.create(admin, { email: EMAIL, role: "UNIVERSITY_SUPERVISOR" });
    expect(created.role).toBe("UNIVERSITY_SUPERVISOR");
    expect(world.invitations[0]).toMatchObject({ role: "UNIVERSITY_SUPERVISOR", organizationId: null });
    expect(world.audit[0]?.metadata).toEqual({ role: "UNIVERSITY_SUPERVISOR" });
    expect(calls.some((call) => call.startsWith("orgLock"))).toBe(false);
  });
});

describe("organization supervisor invitations: accept", () => {
  it("creates the user, role and organization supervisor profile, and no university profile", async () => {
    const { service, world, calls } = build();
    const accepted = await service.accept(acceptInput);
    expect(accepted).toMatchObject({ email: EMAIL, role: "ORGANIZATION_SUPERVISOR" });
    expect(world.roles).toEqual([{ userId: accepted.userId, role: "ORGANIZATION_SUPERVISOR" }]);
    expect(world.organizationProfiles).toEqual([{ userId: accepted.userId, organizationId: "org-1" }]);
    expect(world.universityProfiles).toHaveLength(0);
    expect(world.audit[0]).toMatchObject({
      action: "INVITATION_ACCEPTED",
      metadata: { role: "ORGANIZATION_SUPERVISOR", organizationId: "org-1" },
    });
    expect(calls.indexOf("orgLock:org-1")).toBeLessThan(calls.indexOf("insertUser"));
  });

  it.each(["SUSPENDED", "REJECTED", "PROPOSED"] as const)(
    "refuses acceptance while the organization is %s and creates nothing",
    async (status) => {
      const { service, world, calls } = build({ orgStatus: status });
      await expect(service.accept(acceptInput)).rejects.toThrow(new RegExp(status));
      expect(world.users).toHaveLength(0);
      expect(world.roles).toHaveLength(0);
      expect(world.organizationProfiles).toHaveLength(0);
      expect(calls).toContain("rollback");
    },
  );

  it("fails loudly when an organization supervisor invitation has no organization", async () => {
    const { service, world } = build({ invitationOrganizationId: null });
    await expect(service.accept(acceptInput)).rejects.toThrow(/no organization/i);
    expect(world.users).toHaveLength(0);
  });

  it("still creates a university supervisor profile for university invitations", async () => {
    const { service, world, calls } = build({ invitationRole: "UNIVERSITY_SUPERVISOR", invitationOrganizationId: null });
    const accepted = await service.accept({ ...acceptInput, staffId: "S-100", title: "Dr" });
    expect(accepted.role).toBe("UNIVERSITY_SUPERVISOR");
    expect(world.universityProfiles).toEqual([accepted.userId]);
    expect(world.organizationProfiles).toHaveLength(0);
    expect(calls.some((call) => call.startsWith("orgLock"))).toBe(false);
  });
});

describe("organization supervisor invitations: cancel", () => {
  it("records the real role and organization in the audit event", async () => {
    const { service, world } = build();
    await service.cancel(admin, "inv-1");
    expect(world.audit[0]).toMatchObject({
      action: "INVITATION_CANCELLED",
      metadata: { role: "ORGANIZATION_SUPERVISOR", organizationId: "org-1" },
    });
  });
});
