import { describe, expect, it } from "vitest";
import { Prisma, type ApplicationStatus, type OrganizationStatus } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { ProfileFields } from "../../src/modules/student-profile/student-profile.completeness";
import type {
  ApplicationListQuery,
  ApplicationRecord,
  ApplicationRepository,
} from "../../src/modules/application/application.repository";
import { ApplicationService } from "../../src/modules/application/application.service";
import {
  cancelBodySchema,
  createBodySchema,
  listMineQuerySchema,
  updateDraftBodySchema,
} from "../../src/modules/application/application.validation";

const STUDENT_PROFILE_ID = "student-profile-1";
const actorOf = (userId: string, roles: string[], student?: string): ActorContext =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { ...(student ? { student } : {}), organizationSupervisor: [] },
  }) as unknown as ActorContext;
const student = actorOf("user-student-1", ["STUDENT"], STUDENT_PROFILE_ID);
const otherStudent = actorOf("user-student-2", ["STUDENT"], "student-profile-2");
const studentWithoutProfile = actorOf("user-student-3", ["STUDENT"]);
const admin = actorOf("admin-1", ["ADMIN"]);

const NOW = new Date("2026-11-16T12:00:00.000Z");
const UNRESOLVED: ApplicationStatus[] = ["ADMIN_CREATED", "DRAFT", "SUBMITTED", "UNDER_REVIEW", "APPROVED", "CLAIMED"];
const CANCELLABLE: ApplicationStatus[] = ["DRAFT", "ADMIN_CREATED", "UNDER_REVIEW", "APPROVED"];
const NON_TERMINAL_ATTACHMENT = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"];

const completeProfile = (): ProfileFields => ({
  university: "Multimedia University of Kenya",
  faculty: "Computing and Information Technology",
  department: "Information Technology",
  course: "Bachelor of Science in Information Technology",
  yearOfStudy: 3,
  phone: "+254712345678",
  expectedGraduation: new Date("2027-12-01T00:00:00.000Z"),
});

function record(over: Partial<ApplicationRecord> = {}): ApplicationRecord {
  const at = new Date("2026-11-10T08:00:00.000Z");
  const organizationId = over.organizationId ?? "org-1";
  return {
    id: "app-1",
    studentId: STUDENT_PROFILE_ID,
    organizationId,
    status: "DRAFT",
    createdById: student.userId,
    reviewedById: null,
    reviewedAt: null,
    rejectionReason: null,
    claimedBySupervisorId: null,
    claimedAt: null,
    declineReason: null,
    declinedAt: null,
    studentAcknowledgedAt: null,
    cancelledAt: null,
    cancelledById: null,
    cancellationReason: null,
    createdAt: at,
    updatedAt: at,
    organization: { id: organizationId, name: "Acme Ltd" },
    attachment: null,
    ...over,
  } as ApplicationRecord;
}

class FakeRepo implements ApplicationRepository {
  apps = new Map<string, ApplicationRecord>();
  orgs = new Map<string, OrganizationStatus>([
    ["org-1", "ACTIVE"],
    ["org-2", "ACTIVE"],
  ]);
  attachmentStatuses: string[] = [];
  profiles = new Map<string, ProfileFields>([[STUDENT_PROFILE_ID, completeProfile()]]);
  calls: string[] = [];
  insertError: Error | null = null;
  private next = 1;

  async lockById(_tx: Tx, id: string) {
    this.calls.push(`lock:${id}`);
    const row = this.apps.get(id);
    return row ? { ...row } : null;
  }
  async findOwned(_tx: Tx, studentId: string, id: string) {
    const row = this.apps.get(id);
    return row && row.studentId === studentId ? { ...row } : null;
  }
  async listOwned(_tx: Tx, studentId: string, query: ApplicationListQuery) {
    return [...this.apps.values()]
      .filter((r) => r.studentId === studentId && (!query.status || r.status === query.status))
      .slice(0, query.limit)
      .map((r) => ({ ...r }));
  }
  async findUnresolvedIdForStudent(_tx: Tx, studentId: string) {
    return [...this.apps.values()].find((r) => r.studentId === studentId && UNRESOLVED.includes(r.status))?.id ?? null;
  }
  async hasNonTerminalAttachment() {
    return this.attachmentStatuses.some((status) => NON_TERMINAL_ATTACHMENT.includes(status));
  }
  async lockOrganizationForShare(_tx: Tx, organizationId: string) {
    this.calls.push(`orgLock:${organizationId}`);
    const status = this.orgs.get(organizationId);
    return status ? { status } : null;
  }
  async getProfileFields(_tx: Tx, studentId: string) {
    return this.profiles.get(studentId) ?? null;
  }
  async insertDraft(_tx: Tx, input: { studentId: string; organizationId: string; createdById: string }) {
    if (this.insertError) throw this.insertError;
    this.calls.push("insert");
    const created = record({ id: `app-new-${this.next++}`, ...input, status: "DRAFT" });
    this.apps.set(created.id, created);
    return { ...created };
  }
  async updateDraftOrganization(_tx: Tx, id: string, organizationId: string) {
    const row = this.apps.get(id);
    if (!row || row.status !== "DRAFT") return false;
    this.apps.set(id, { ...row, organizationId, organization: { id: organizationId, name: "Acme Ltd" } });
    return true;
  }
  async submitDraft(_tx: Tx, id: string) {
    return this.move(id, ["DRAFT"], { status: "UNDER_REVIEW" });
  }
  async acknowledge(_tx: Tx, id: string) {
    return this.move(id, ["ADMIN_CREATED"], { status: "UNDER_REVIEW", studentAcknowledgedAt: NOW });
  }
  async cancel(_tx: Tx, input: { id: string; cancelledById: string; reason: string | null }) {
    return this.move(input.id, CANCELLABLE, {
      status: "CANCELLED",
      cancelledAt: NOW,
      cancelledById: input.cancelledById,
      cancellationReason: input.reason,
    });
  }
  private move(id: string, from: ApplicationStatus[], patch: Partial<ApplicationRecord>) {
    const row = this.apps.get(id);
    if (!row || !from.includes(row.status)) return false;
    this.apps.set(id, { ...row, ...patch });
    return true;
  }
}

function build(initial: ApplicationRecord[] = []) {
  const repo = new FakeRepo();
  initial.forEach((r) => repo.apps.set(r.id, r));
  const events: AuditEvent[] = [];
  let auditFails = false;
  const audit = {
    record: async (_tx: Tx, event: AuditEvent) => {
      if (auditFails) throw new Error("audit unavailable");
      events.push(event);
    },
  };
  // Restores state when the callback throws, like a database rollback.
  const runTx: TxRunner = async (fn) => {
    const snapshot = new Map([...repo.apps].map(([key, value]) => [key, { ...value }]));
    const count = events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.apps = snapshot;
      events.length = count;
      throw error;
    }
  };
  let uncleared = false;
  const clearance = { hasUnclearedTermination: async () => uncleared };
  return {
    service: new ApplicationService({ repo, audit, runTx, clearance }),
    repo,
    events,
    failAudit: () => (auditFails = true),
    setUncleared: (value: boolean) => (uncleared = value),
  };
}

describe("ApplicationService.create", () => {
  it("creates a DRAFT attributed to the student, locks the organization first, and audits it", async () => {
    const { service, repo, events } = build();
    const view = await service.create(student, { organizationId: "org-1" });
    expect(view).toMatchObject({ status: "DRAFT", createdBy: "STUDENT", organization: { id: "org-1", name: "Acme Ltd" } });
    expect(repo.apps.get(view.id)).toMatchObject({ studentId: STUDENT_PROFILE_ID, createdById: student.userId });
    expect(events).toEqual([
      expect.objectContaining({
        action: "APPLICATION_CREATED",
        actorUserId: student.userId,
        targetId: view.id,
        metadata: { toStatus: "DRAFT", organizationId: "org-1" },
      }),
    ]);
    expect(repo.calls.indexOf("orgLock:org-1")).toBeLessThan(repo.calls.indexOf("insert"));
  });

  it.each(["PROPOSED", "APPROVED", "REJECTED", "SUSPENDED"] as const)(
    "refuses an organization that is %s without writing anything",
    async (status) => {
      const { service, repo, events } = build();
      repo.orgs.set("org-1", status);
      await expect(service.create(student, { organizationId: "org-1" })).rejects.toThrow();
      expect(repo.apps.size).toBe(0);
      expect(events).toHaveLength(0);
    },
  );

  it("refuses an unknown organization", async () => {
    const { service, repo } = build();
    await expect(service.create(student, { organizationId: "missing" })).rejects.toThrow();
    expect(repo.apps.size).toBe(0);
  });

  it.each(UNRESOLVED)("refuses a second application while one is %s", async (status) => {
    const { service, repo } = build([record({ status })]);
    await expect(service.create(student, { organizationId: "org-2" })).rejects.toThrow(/already have an application/);
    expect(repo.calls).not.toContain("insert");
  });

  it.each(["REJECTED", "DECLINED", "CANCELLED", "ACCEPTED"] as const)(
    "allows a new application after a %s one",
    async (status) => {
      const { service } = build([record({ status })]);
      await expect(service.create(student, { organizationId: "org-2" })).resolves.toMatchObject({ status: "DRAFT" });
    },
  );

  it.each(["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"])("refuses while an attachment is %s", async (status) => {
    const { service, repo } = build();
    repo.attachmentStatuses = [status];
    await expect(service.create(student, { organizationId: "org-1" })).rejects.toThrow(/attachment in progress/);
    expect(repo.apps.size).toBe(0);
  });

  it.each(["COMPLETED", "ENDED_EARLY"])("allows a new application after a %s attachment", async (status) => {
    const { service, repo } = build();
    repo.attachmentStatuses = [status];
    await expect(service.create(student, { organizationId: "org-1" })).resolves.toMatchObject({ status: "DRAFT" });
  });

  it("turns a unique-index race into a conflict", async () => {
    const { service, repo } = build();
    repo.insertError = new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
    await expect(service.create(student, { organizationId: "org-1" })).rejects.toThrow(/already have an application/);
  });

  it("denies admins and students without a profile", async () => {
    const { service } = build();
    await expect(service.create(admin, { organizationId: "org-1" })).rejects.toThrow();
    await expect(service.create(studentWithoutProfile, { organizationId: "org-1" })).rejects.toThrow();
  });
});

describe("ApplicationService.updateDraft", () => {
  it("changes the organization of a draft and audits from and to", async () => {
    const { service, repo, events } = build([record()]);
    const view = await service.updateDraft(student, "app-1", { organizationId: "org-2" });
    expect(view.organization.id).toBe("org-2");
    expect(repo.apps.get("app-1")?.organizationId).toBe("org-2");
    expect(events[0]).toMatchObject({
      action: "APPLICATION_UPDATED",
      metadata: { fromOrganizationId: "org-1", toOrganizationId: "org-2" },
    });
  });

  it("is a no-op, with no audit event, when the organization is unchanged", async () => {
    const { service, events } = build([record()]);
    await service.updateDraft(student, "app-1", { organizationId: "org-1" });
    expect(events).toHaveLength(0);
  });

  it("refuses an inactive target organization, a non-draft, and someone else's application", async () => {
    const { service, repo } = build([record(), record({ id: "app-2", status: "UNDER_REVIEW" })]);
    repo.orgs.set("org-2", "SUSPENDED");
    await expect(service.updateDraft(student, "app-1", { organizationId: "org-2" })).rejects.toThrow();
    repo.orgs.set("org-2", "ACTIVE");
    await expect(service.updateDraft(student, "app-2", { organizationId: "org-2" })).rejects.toThrow(/draft/);
    await expect(service.updateDraft(otherStudent, "app-1", { organizationId: "org-2" })).rejects.toThrow(/not found/i);
    expect(repo.apps.get("app-1")?.organizationId).toBe("org-1");
  });
});

describe("ApplicationService.submit", () => {
  it("moves a draft to UNDER_REVIEW and audits it", async () => {
    const { service, repo, events } = build([record()]);
    const view = await service.submit(student, "app-1");
    expect(view.status).toBe("UNDER_REVIEW");
    expect(repo.apps.get("app-1")?.status).toBe("UNDER_REVIEW");
    expect(events[0]).toMatchObject({
      action: "APPLICATION_SUBMITTED",
      metadata: { fromStatus: "DRAFT", toStatus: "UNDER_REVIEW", organizationId: "org-1" },
    });
    expect(repo.calls.indexOf("lock:app-1")).toBeLessThan(repo.calls.indexOf("orgLock:org-1"));
  });

  it("requires a complete profile", async () => {
    const { service, repo, events } = build([record()]);
    repo.profiles.set(STUDENT_PROFILE_ID, { ...completeProfile(), phone: null });
    await expect(service.submit(student, "app-1")).rejects.toThrow(/Complete your profile/);
    expect(repo.apps.get("app-1")?.status).toBe("DRAFT");
    expect(events).toHaveLength(0);
  });

  it.each(["PROPOSED", "APPROVED", "REJECTED", "SUSPENDED"] as const)(
    "refuses when the organization is %s",
    async (status) => {
      const { service, repo } = build([record()]);
      repo.orgs.set("org-1", status);
      await expect(service.submit(student, "app-1")).rejects.toThrow(/not accepting applications/);
      expect(repo.apps.get("app-1")?.status).toBe("DRAFT");
    },
  );

  it.each(["ADMIN_CREATED", "UNDER_REVIEW", "APPROVED", "CLAIMED", "CANCELLED"] as const)(
    "refuses to submit an application that is %s",
    async (status) => {
      const { service } = build([record({ status })]);
      await expect(service.submit(student, "app-1")).rejects.toThrow(/Cannot submit/);
    },
  );

  it("hides other students' applications behind a 404", async () => {
    const { service } = build([record()]);
    await expect(service.submit(otherStudent, "app-1")).rejects.toThrow(/not found/i);
  });

  it("rolls back when the audit write fails", async () => {
    const { service, repo, events, failAudit } = build([record()]);
    failAudit();
    await expect(service.submit(student, "app-1")).rejects.toThrow(/audit unavailable/);
    expect(repo.apps.get("app-1")?.status).toBe("DRAFT");
    expect(events).toHaveLength(0);
  });
});

describe("ApplicationService.acknowledge", () => {
  const adminCreated = () => record({ status: "ADMIN_CREATED", createdById: admin.userId });

  it("moves an Admin-created application to UNDER_REVIEW and records the acknowledgement time", async () => {
    const { service, repo, events } = build([adminCreated()]);
    const view = await service.acknowledge(student, "app-1");
    expect(view).toMatchObject({ status: "UNDER_REVIEW", createdBy: "ADMIN", studentAcknowledgedAt: NOW });
    expect(repo.apps.get("app-1")?.studentAcknowledgedAt).toEqual(NOW);
    expect(events[0]).toMatchObject({
      action: "APPLICATION_ACKNOWLEDGED",
      metadata: { fromStatus: "ADMIN_CREATED", toStatus: "UNDER_REVIEW", organizationId: "org-1" },
    });
  });

  it("applies the same organization and profile conditions as submit", async () => {
    const { service, repo } = build([adminCreated()]);
    repo.orgs.set("org-1", "SUSPENDED");
    await expect(service.acknowledge(student, "app-1")).rejects.toThrow(/not accepting applications/);
    repo.orgs.set("org-1", "ACTIVE");
    repo.profiles.set(STUDENT_PROFILE_ID, { ...completeProfile(), yearOfStudy: null });
    await expect(service.acknowledge(student, "app-1")).rejects.toThrow(/Complete your profile/);
    expect(repo.apps.get("app-1")?.status).toBe("ADMIN_CREATED");
  });

  it("only applies to ADMIN_CREATED applications", async () => {
    const { service } = build([record()]);
    await expect(service.acknowledge(student, "app-1")).rejects.toThrow(/Cannot acknowledge/);
  });
});

describe("ApplicationService.cancel", () => {
  it.each(CANCELLABLE)("cancels an application that is %s, recording who and when", async (status) => {
    const { service, repo, events } = build([record({ status })]);
    const view = await service.cancel(student, "app-1", { reason: "Changed my plans" });
    expect(view).toMatchObject({ status: "CANCELLED", cancelledAt: NOW, cancellationReason: "Changed my plans" });
    expect(repo.apps.get("app-1")).toMatchObject({ cancelledById: student.userId });
    expect(events[0]).toMatchObject({
      action: "APPLICATION_CANCELLED",
      metadata: { fromStatus: status, toStatus: "CANCELLED" },
    });
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("Changed my plans"); // no reason text in audit
  });

  it("accepts a cancellation without a reason", async () => {
    const { service, repo } = build([record()]);
    await service.cancel(student, "app-1", {});
    expect(repo.apps.get("app-1")?.cancellationReason).toBeNull();
  });

  it.each(["SUBMITTED", "CLAIMED", "ACCEPTED", "REJECTED", "DECLINED", "CANCELLED"] as const)(
    "refuses to cancel an application that is %s",
    async (status) => {
      const { service, repo, events } = build([record({ status })]);
      await expect(service.cancel(student, "app-1", {})).rejects.toThrow(/Cannot cancel/);
      expect(repo.apps.get("app-1")?.status).toBe(status);
      expect(events).toHaveLength(0);
    },
  );

  it("does not let another student cancel it", async () => {
    const { service, repo } = build([record()]);
    await expect(service.cancel(otherStudent, "app-1", {})).rejects.toThrow(/not found/i);
    expect(repo.apps.get("app-1")?.status).toBe("DRAFT");
  });
});

describe("ApplicationService reads", () => {
  it("lists only the student's own applications, optionally by status", async () => {
    const { service } = build([
      record({ id: "app-1" }),
      record({ id: "app-2", status: "CANCELLED", cancelledAt: NOW, cancelledById: student.userId }),
      record({ id: "app-3", studentId: "student-profile-2" }),
    ]);
    expect((await service.listMine(student, { limit: 10 })).map((v) => v.id).sort()).toEqual(["app-1", "app-2"]);
    expect((await service.listMine(student, { limit: 10, status: "CANCELLED" })).map((v) => v.id)).toEqual(["app-2"]);
  });

  it("shows own applications without reviewer or supervisor identities", async () => {
    const { service } = build([
      record({
        status: "ACCEPTED",
        createdById: admin.userId,
        reviewedById: "reviewer-9",
        reviewedAt: NOW,
        claimedBySupervisorId: "supervisor-9",
        claimedAt: NOW,
        attachment: { id: "attachment-1" },
      }),
    ]);
    const view = await service.getMine(student, "app-1");
    expect(view).toMatchObject({ createdBy: "ADMIN", attachmentId: "attachment-1", reviewedAt: NOW });
    expect(view).not.toHaveProperty("reviewedById");
    expect(view).not.toHaveProperty("claimedBySupervisorId");
  });

  it("returns 404 for another student's application and for a missing one", async () => {
    const { service } = build([record()]);
    await expect(service.getMine(otherStudent, "app-1")).rejects.toThrow(/not found/i);
    await expect(service.getMine(student, "missing")).rejects.toThrow(/not found/i);
  });
});

describe("application validation", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";

  it("validates create and edit bodies strictly", () => {
    expect(createBodySchema.safeParse({ organizationId: uuid }).success).toBe(true);
    expect(createBodySchema.safeParse({ organizationId: "not-a-uuid" }).success).toBe(false);
    expect(createBodySchema.safeParse({ organizationId: uuid, status: "APPROVED" }).success).toBe(false);
    expect(updateDraftBodySchema.safeParse({}).success).toBe(false);
  });

  describe("ApplicationService.create: reapplication clearance", () => {
    it("refuses while the student has an uncleared termination and creates nothing", async () => {
      const { service, repo, setUncleared } = build();
      setUncleared(true);
      await expect(service.create(student, { organizationId: "org-1" })).rejects.toThrow(/administrator must clear/);
      expect(repo.apps.size).toBe(0);
    });

    it("allows creation once nothing is waiting for clearance", async () => {
      const { service, setUncleared } = build();
      setUncleared(true);
      setUncleared(false);
      await expect(service.create(student, { organizationId: "org-1" })).resolves.toMatchObject({ status: "DRAFT" });
    });
  });

  it("trims an optional cancellation reason", () => {
    expect(cancelBodySchema.parse({})).toEqual({});
    expect(cancelBodySchema.parse({ reason: "  moved  " })).toEqual({ reason: "moved" });
    expect(cancelBodySchema.safeParse({ reason: "   " }).success).toBe(false);
    expect(cancelBodySchema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
  });

  it("validates list queries", () => {
    expect(listMineQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(listMineQuerySchema.safeParse({ status: "BOGUS" }).success).toBe(false);
    expect(listMineQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});
