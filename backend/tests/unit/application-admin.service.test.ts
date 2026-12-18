import { describe, expect, it } from "vitest";
import { Prisma, type ApplicationStatus, type OrganizationStatus } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type {
  AdminApplicationListQuery,
  AdminApplicationRecord,
  ApplicationAdminRepository,
} from "../../src/modules/application/application-admin.repository";
import { ApplicationAdminService } from "../../src/modules/application/application-admin.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";
import {
  adminCancelBodySchema,
  adminCreateBodySchema,
  adminListQuerySchema,
  adminRejectBodySchema,
} from "../../src/modules/application/application-admin.validation";

const actorOf = (userId: string, roles: string[]): ActorContext =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { organizationSupervisor: [] },
  }) as unknown as ActorContext;
const admin = actorOf("admin-1", ["ADMIN"]);
const student = actorOf("user-student-1", ["STUDENT"]);

const NOW = new Date("2026-11-17T09:00:00.000Z");
const UNRESOLVED: ApplicationStatus[] = ["ADMIN_CREATED", "DRAFT", "SUBMITTED", "UNDER_REVIEW", "APPROVED", "CLAIMED"];
const NON_TERMINAL_ATTACHMENT = ["CONFIRMED", "ACTIVE", "COMPLETION_PENDING"];

function record(over: Partial<AdminApplicationRecord> = {}): AdminApplicationRecord {
  const at = new Date("2026-11-10T08:00:00.000Z");
  const organizationId = over.organizationId ?? "org-1";
  const studentId = over.studentId ?? "student-profile-1";
  return {
    id: "app-1",
    studentId,
    organizationId,
    status: "UNDER_REVIEW",
    createdById: "user-student-1",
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
    student: {
      id: studentId,
      registrationNumber: "CIT-221-029/2024",
      university: "Multimedia University of Kenya",
      faculty: "Computing and Information Technology",
      department: "Information Technology",
      course: "Bachelor of Science in Information Technology",
      yearOfStudy: 3,
      expectedGraduation: new Date("2027-12-01T00:00:00.000Z"),
      user: { name: "Jane Student", email: "jane@example.test" },
    },
    ...over,
  } as AdminApplicationRecord;
}

class FakeRepo implements ApplicationAdminRepository {
  apps = new Map<string, AdminApplicationRecord>();
  students = new Map<string, string>([["student-profile-1", "ACTIVE"]]);
  orgs = new Map<string, OrganizationStatus>([["org-1", "ACTIVE"]]);
  attachmentStatuses: string[] = [];
  calls: string[] = [];
  insertError: Error | null = null;
  private next = 1;

  async lockById(_tx: Tx, id: string) {
    this.calls.push(`lock:${id}`);
    const row = this.apps.get(id);
    return row ? { ...row } : null;
  }
  async findById(_tx: Tx, id: string) {
    const row = this.apps.get(id);
    return row ? { ...row } : null;
  }
  async list(_tx: Tx, query: AdminApplicationListQuery) {
    return [...this.apps.values()]
      .filter((r) => !query.status || r.status === query.status)
      .filter((r) => !query.studentId || r.studentId === query.studentId)
      .filter((r) => !query.organizationId || r.organizationId === query.organizationId)
      .slice(0, query.limit)
      .map((r) => ({ ...r }));
  }
  async lockStudentForShare(_tx: Tx, studentId: string) {
    this.calls.push(`studentLock:${studentId}`);
    const userStatus = this.students.get(studentId);
    return userStatus ? { userStatus } : null;
  }
  async lockOrganizationForShare(_tx: Tx, organizationId: string) {
    this.calls.push(`orgLock:${organizationId}`);
    const status = this.orgs.get(organizationId);
    return status ? { status } : null;
  }
  async findUnresolvedIdForStudent(_tx: Tx, studentId: string) {
    return [...this.apps.values()].find((r) => r.studentId === studentId && UNRESOLVED.includes(r.status))?.id ?? null;
  }
  async hasNonTerminalAttachment() {
    return this.attachmentStatuses.some((status) => NON_TERMINAL_ATTACHMENT.includes(status));
  }
  async insertAdminCreated(_tx: Tx, input: { studentId: string; organizationId: string; createdById: string }) {
    if (this.insertError) throw this.insertError;
    this.calls.push("insert");
    const created = record({ id: `app-new-${this.next++}`, ...input, status: "ADMIN_CREATED" });
    this.apps.set(created.id, created);
    return { ...created };
  }
  async approve(_tx: Tx, input: { id: string; reviewerId: string }) {
    return this.move(input.id, ["UNDER_REVIEW"], {
      status: "APPROVED",
      reviewedById: input.reviewerId,
      reviewedAt: NOW,
    });
  }
  async reject(_tx: Tx, input: { id: string; reviewerId: string; reason: string }) {
    return this.move(input.id, ["UNDER_REVIEW"], {
      status: "REJECTED",
      reviewedById: input.reviewerId,
      reviewedAt: NOW,
      rejectionReason: input.reason,
    });
  }
  async cancel(_tx: Tx, input: { id: string; cancelledById: string; reason: string }) {
    return this.move(input.id, UNRESOLVED, {
      status: "CANCELLED",
      cancelledAt: NOW,
      cancelledById: input.cancelledById,
      cancellationReason: input.reason,
    });
  }
  private move(id: string, from: ApplicationStatus[], patch: Partial<AdminApplicationRecord>) {
    const row = this.apps.get(id);
    if (!row || !from.includes(row.status)) return false;
    this.apps.set(id, { ...row, ...patch });
    return true;
  }
}

function build(initial: AdminApplicationRecord[] = []) {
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
  const runTx: TxRunner = async (fn) => {
    const snapshot = new Map([...repo.apps].map(([key, value]) => [key, { ...value }]));
    const count = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.apps = snapshot;
      events.length = count;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  let uncleared = false;
  const clearance = { hasUnclearedTermination: async () => uncleared };
  const notifications = createTestNotificationEmitter();
  return {
    service: new ApplicationAdminService({ repo, audit, runTx, clearance, notifications: notifications.emitter }),
    repo,
    events,
    notifications: notifications.events,
    failAudit: () => (auditFails = true),
    setUncleared: (value: boolean) => (uncleared = value),
  };
}

const createInput = { studentId: "student-profile-1", organizationId: "org-1" };

describe("ApplicationAdminService.create", () => {
  it("creates an ADMIN_CREATED application attributed to the admin, locking student then organization first", async () => {
    const { service, repo, events } = build();
    const view = await service.create(admin, createInput);
    expect(view).toMatchObject({ status: "ADMIN_CREATED", createdById: admin.userId });
    expect(repo.apps.get(view.id)).toMatchObject({ studentId: "student-profile-1", createdById: admin.userId });
    expect(events).toEqual([
      expect.objectContaining({
        action: "APPLICATION_CREATED",
        actorUserId: admin.userId,
        targetId: view.id,
        metadata: { toStatus: "ADMIN_CREATED", organizationId: "org-1", studentId: "student-profile-1" },
      }),
    ]);
    const order = (call: string) => repo.calls.indexOf(call);
    expect(order("studentLock:student-profile-1")).toBeLessThan(order("orgLock:org-1"));
    expect(order("orgLock:org-1")).toBeLessThan(order("insert"));
  });

  it("notifies the student after creating the application in the transaction", async () => {
    const { service, notifications } = build();
    const created = await service.create(admin, createInput);
    expect(notifications).toEqual([
      {
        key: "APPLICATION_ADMIN_CREATED",
        params: {
          recipientUserIds: ["user-student-profile-1"],
          actorUserId: admin.userId,
          entityId: created.id,
        },
      },
    ]);
  });

  it("refuses an unknown student", async () => {
    const { service, repo } = build();
    await expect(service.create(admin, { ...createInput, studentId: "missing" })).rejects.toThrow();
    expect(repo.apps.size).toBe(0);
  });

  it.each(["PENDING_VERIFICATION", "DEACTIVATED"])("refuses a student whose account is %s", async (userStatus) => {
    const { service, repo } = build();
    repo.students.set("student-profile-1", userStatus);
    await expect(service.create(admin, createInput)).rejects.toThrow(/not active/);
    expect(repo.apps.size).toBe(0);
  });

  it.each(["PROPOSED", "APPROVED", "REJECTED", "SUSPENDED"] as const)(
    "refuses an organization that is %s",
    async (status) => {
      const { service, repo, events } = build();
      repo.orgs.set("org-1", status);
      await expect(service.create(admin, createInput)).rejects.toThrow(new RegExp(status));
      expect(repo.apps.size).toBe(0);
      expect(events).toHaveLength(0);
    },
  );

  it("refuses an unknown organization", async () => {
    const { service, repo } = build();
    await expect(service.create(admin, { ...createInput, organizationId: "missing" })).rejects.toThrow();
    expect(repo.apps.size).toBe(0);
  });

  it.each(UNRESOLVED)("refuses when the student already has an application that is %s", async (status) => {
    const { service, repo } = build([record({ status })]);
    await expect(service.create(admin, createInput)).rejects.toThrow(/already has an application/);
    expect(repo.calls).not.toContain("insert");
  });

  it.each(["REJECTED", "DECLINED", "CANCELLED", "ACCEPTED"] as const)(
    "allows a new application after a %s one",
    async (status) => {
      const { service } = build([record({ status })]);
      await expect(service.create(admin, createInput)).resolves.toMatchObject({ status: "ADMIN_CREATED" });
    },
  );

  it.each(NON_TERMINAL_ATTACHMENT)("refuses while the student's attachment is %s", async (status) => {
    const { service, repo } = build();
    repo.attachmentStatuses = [status];
    await expect(service.create(admin, createInput)).rejects.toThrow(/attachment in progress/);
    expect(repo.apps.size).toBe(0);
  });

  it.each(["COMPLETED", "ENDED_EARLY"])("allows creation after a %s attachment", async (status) => {
    const { service, repo } = build();
    repo.attachmentStatuses = [status];
    await expect(service.create(admin, createInput)).resolves.toMatchObject({ status: "ADMIN_CREATED" });
  });

  it("turns a unique-index race into a conflict", async () => {
    const { service, repo } = build();
    repo.insertError = new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
    await expect(service.create(admin, createInput)).rejects.toThrow(/already has an application/);
  });

  it("denies non-admin actors", async () => {
    const { service } = build();
    await expect(service.create(student, createInput)).rejects.toThrow();
  });
});

describe("ApplicationAdminService.approve", () => {
  it("approves an UNDER_REVIEW application, recording the reviewer, and audits it", async () => {
    const { service, repo, events, notifications } = build([record()]);
    const view = await service.approve(admin, "app-1");
    expect(view).toMatchObject({ status: "APPROVED", reviewedById: admin.userId, reviewedAt: NOW });
    expect(repo.apps.get("app-1")).toMatchObject({ status: "APPROVED", reviewedById: admin.userId });
    expect(events[0]).toMatchObject({
      action: "APPLICATION_APPROVED",
      metadata: { fromStatus: "UNDER_REVIEW", toStatus: "APPROVED" },
    });
    expect(notifications[0]).toMatchObject({
      key: "APPLICATION_APPROVED",
      params: {
        recipientUserIds: ["organization-supervisor-user"],
        actorUserId: admin.userId,
        entityId: "app-1",
      },
    });
  });

  it("lets the Admin who created the application review it (V1)", async () => {
    const { service } = build([record({ createdById: admin.userId })]);
    await expect(service.approve(admin, "app-1")).resolves.toMatchObject({ status: "APPROVED" });
  });

  it("does not consult the organization: a suspended organization does not block approval", async () => {
    const { service, repo } = build([record()]);
    repo.orgs.set("org-1", "SUSPENDED");
    await expect(service.approve(admin, "app-1")).resolves.toMatchObject({ status: "APPROVED" });
    expect(repo.calls.some((call) => call.startsWith("orgLock"))).toBe(false);
  });

  it.each(["ADMIN_CREATED", "DRAFT", "SUBMITTED", "APPROVED", "CLAIMED", "ACCEPTED", "REJECTED", "DECLINED", "CANCELLED"] as const)(
    "refuses to approve an application that is %s",
    async (status) => {
      const { service, repo, events } = build([record({ status })]);
      await expect(service.approve(admin, "app-1")).rejects.toThrow(/Cannot approve/);
      expect(repo.apps.get("app-1")?.status).toBe(status);
      expect(events).toHaveLength(0);
    },
  );

  it("returns 404 for a missing application and denies non-admins", async () => {
    const { service } = build([record()]);
    await expect(service.approve(admin, "missing")).rejects.toThrow(/not found/i);
    await expect(service.approve(student, "app-1")).rejects.toThrow();
  });

  it("rolls back when the audit write fails", async () => {
    const { service, repo, events, failAudit } = build([record()]);
    failAudit();
    await expect(service.approve(admin, "app-1")).rejects.toThrow(/audit unavailable/);
    expect(repo.apps.get("app-1")?.status).toBe("UNDER_REVIEW");
    expect(repo.apps.get("app-1")?.reviewedById).toBeNull();
    expect(events).toHaveLength(0);
  });
});

describe("ApplicationAdminService.reject", () => {
  it("rejects with a reason on the row, the reviewer recorded, and no reason text in the audit", async () => {
    const { service, repo, events, notifications } = build([record()]);
    const view = await service.reject(admin, "app-1", { reason: "Placement is outside programme scope" });
    expect(view).toMatchObject({
      status: "REJECTED",
      reviewedById: admin.userId,
      rejectionReason: "Placement is outside programme scope",
    });
    expect(repo.apps.get("app-1")?.status).toBe("REJECTED");
    expect(events[0]).toMatchObject({
      action: "APPLICATION_REJECTED",
      metadata: { fromStatus: "UNDER_REVIEW", toStatus: "REJECTED" },
    });
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("outside programme scope");
    expect(notifications[0]).toMatchObject({
      key: "APPLICATION_REJECTED",
      params: { recipientUserIds: ["user-student-profile-1"], actorUserId: admin.userId, entityId: "app-1" },
    });
  });

  it.each(["APPROVED", "DRAFT", "CLAIMED", "CANCELLED"] as const)(
    "refuses to reject an application that is %s",
    async (status) => {
      const { service, repo } = build([record({ status })]);
      await expect(service.reject(admin, "app-1", { reason: "Not suitable for this programme" })).rejects.toThrow(
        /Cannot reject/,
      );
      expect(repo.apps.get("app-1")?.status).toBe(status);
    },
  );
});

describe("ApplicationAdminService.cancel", () => {
  it.each(UNRESOLVED)("cancels an application that is %s, recording who, when and why", async (status) => {
    const { service, repo, events, notifications } = build([record({ status })]);
    const view = await service.cancel(admin, "app-1", { reason: "Withdrawn by the department" });
    expect(view).toMatchObject({
      status: "CANCELLED",
      cancelledAt: NOW,
      cancelledById: admin.userId,
      cancellationReason: "Withdrawn by the department",
    });
    expect(repo.apps.get("app-1")?.status).toBe("CANCELLED");
    expect(events[0]).toMatchObject({
      action: "APPLICATION_CANCELLED",
      metadata: { fromStatus: status, toStatus: "CANCELLED", cancelledBy: "ADMIN" },
    });
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("department");
    expect(notifications[0]).toMatchObject({
      key: "APPLICATION_ADMIN_CANCELLED",
      params: { recipientUserIds: ["user-student-profile-1"], actorUserId: admin.userId, entityId: "app-1" },
    });
  });

  it("keeps the claim fields when cancelling a CLAIMED application", async () => {
    const { service, repo } = build([record({ status: "CLAIMED", claimedBySupervisorId: "sup-1", claimedAt: NOW })]);
    await service.cancel(admin, "app-1", { reason: "Organization withdrew the vacancy" });
    expect(repo.apps.get("app-1")).toMatchObject({ claimedBySupervisorId: "sup-1", claimedAt: NOW });
  });

  it.each(["ACCEPTED", "REJECTED", "DECLINED", "CANCELLED"] as const)(
    "refuses to cancel an application that is %s",
    async (status) => {
      const { service, repo, events } = build([record({ status })]);
      await expect(service.cancel(admin, "app-1", { reason: "Administrative correction" })).rejects.toThrow(
        /Cannot cancel/,
      );
      expect(repo.apps.get("app-1")?.status).toBe(status);
      expect(events).toHaveLength(0);
    },
  );
});

describe("ApplicationAdminService reads", () => {
  it("lists with status, student and organization filters", async () => {
    const { service } = build([
      record({ id: "app-1" }),
      record({ id: "app-2", status: "APPROVED" }),
      record({ id: "app-3", studentId: "student-profile-2" }),
      record({ id: "app-4", organizationId: "org-2" }),
    ]);
    const ids = async (query: AdminApplicationListQuery) =>
      (await service.list(admin, query)).map((view) => view.id).sort();
    expect(await ids({ limit: 10 })).toEqual(["app-1", "app-2", "app-3", "app-4"]);
    expect(await ids({ limit: 10, status: "APPROVED" })).toEqual(["app-2"]);
    expect(await ids({ limit: 10, studentId: "student-profile-2" })).toEqual(["app-3"]);
    expect(await ids({ limit: 10, organizationId: "org-2" })).toEqual(["app-4"]);
  });

  it("shows the student's identity and academics but not their phone", async () => {
    const { service } = build([record({ reviewedById: "admin-9", reviewedAt: NOW })]);
    const view = await service.get(admin, "app-1");
    expect(view.student).toMatchObject({
      name: "Jane Student",
      email: "jane@example.test",
      registrationNumber: "CIT-221-029/2024",
      course: "Bachelor of Science in Information Technology",
      yearOfStudy: 3,
    });
    expect(view.student).not.toHaveProperty("phone");
    expect(view).toMatchObject({ reviewedById: "admin-9", organization: { id: "org-1", name: "Acme Ltd" } });
  });

  it("returns 404 for a missing application", async () => {
    const { service } = build();
    await expect(service.get(admin, "missing")).rejects.toThrow(/not found/i);
  });

  it("denies non-admin actors", async () => {
    const { service } = build([record()]);
    await expect(service.list(student, { limit: 10 })).rejects.toThrow();
    await expect(service.get(student, "app-1")).rejects.toThrow();
  });
});

describe("admin application validation", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";

  it("requires both ids on create, strictly", () => {
    expect(adminCreateBodySchema.safeParse({ studentId: uuid, organizationId: uuid }).success).toBe(true);
    expect(adminCreateBodySchema.safeParse({ studentId: uuid }).success).toBe(false);
    expect(adminCreateBodySchema.safeParse({ studentId: uuid, organizationId: uuid, status: "APPROVED" }).success).toBe(
      false,
    );
  });

  describe("ApplicationAdminService.create: reapplication clearance", () => {
    it("does not let an Admin bypass a pending clearance requirement", async () => {
      const { service, repo, setUncleared } = build();
      setUncleared(true);
      await expect(service.create(admin, createInput)).rejects.toThrow(/cleared by an administrator/);
      expect(repo.apps.size).toBe(0);
    });

    it("allows creation once nothing is waiting for clearance", async () => {
      const { service, setUncleared } = build();
      setUncleared(true);
      setUncleared(false);
      await expect(service.create(admin, createInput)).resolves.toMatchObject({ status: "ADMIN_CREATED" });
    });
  });

  it("requires a trimmed reason of 10 to 500 characters for reject and cancel", () => {
    for (const schema of [adminRejectBodySchema, adminCancelBodySchema]) {
      expect(schema.parse({ reason: "  A clear reason here  " })).toEqual({ reason: "A clear reason here" });
      expect(schema.safeParse({}).success).toBe(false);
      expect(schema.safeParse({ reason: "too short" }).success).toBe(false);
      expect(schema.safeParse({ reason: "x".repeat(501) }).success).toBe(false);
    }
  });

  it("validates list queries", () => {
    expect(adminListQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(adminListQuerySchema.safeParse({ studentId: "nope" }).success).toBe(false);
    expect(adminListQuerySchema.safeParse({ status: "BOGUS" }).success).toBe(false);
  });
});
