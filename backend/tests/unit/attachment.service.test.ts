import { describe, expect, it } from "vitest";
import type { AttachmentStatus } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import {
  ASSIGNABLE_STATUSES,
  type AdminAttachmentFilter,
  type AdminAttachmentRecord,
  type AttachmentRepository,
  type StudentAttachmentFilter,
  type StudentAttachmentRecord,
} from "../../src/modules/attachment/attachment.repository";
import { AttachmentService } from "../../src/modules/attachment/attachment.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";
import {
  adminAttachmentListQuerySchema,
  assignSupervisorBodySchema,
  studentAttachmentListQuerySchema,
} from "../../src/modules/attachment/attachment.validation";

const actorOf = (userId: string, roles: string[], student?: string): ActorContext =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { ...(student ? { student } : {}), organizationSupervisor: [] },
  }) as unknown as ActorContext;
const admin = actorOf("admin-1", ["ADMIN"]);
const student = actorOf("user-student-1", ["STUDENT"], "student-profile-1");
const otherStudent = actorOf("user-student-2", ["STUDENT"], "student-profile-2");
const studentWithoutProfile = actorOf("user-student-3", ["STUDENT"]);
const orgSupervisor = actorOf("user-org-1", ["ORGANIZATION_SUPERVISOR"]);

const ASSIGNABLE = [...ASSIGNABLE_STATUSES] as AttachmentStatus[];

function attachment(over: Partial<AdminAttachmentRecord> = {}): AdminAttachmentRecord {
  const at = new Date("2026-11-10T08:00:00.000Z");
  const studentId = over.studentId ?? "student-profile-1";
  const organizationId = over.organizationId ?? "org-1";
  return {
    id: "att-1",
    applicationId: "app-1",
    studentId,
    organizationId,
    organizationSupervisorId: "org-sup-1",
    universitySupervisorId: null,
    status: "CONFIRMED",
    outcome: null,
    startDate: new Date("2026-12-01T00:00:00.000Z"),
    endDate: new Date("2027-03-01T00:00:00.000Z"),
    reportingPeriodLengthDays: 7,
    previousAttachmentId: null,
    createdAt: at,
    updatedAt: at,
    organization: { id: organizationId, name: "Acme Ltd" },
    student: {
      id: studentId,
      registrationNumber: "CIT-221-029/2024",
      university: "Multimedia University of Kenya",
      faculty: "Computing and Information Technology",
      department: "Information Technology",
      course: "Bachelor of Science in Information Technology",
      yearOfStudy: 3,
      user: { name: "Jane Student", email: "jane@example.test" },
    },
    organizationSupervisor: { id: "org-sup-1", user: { name: "Olive Org" } },
    universitySupervisor: null,
    terminationRecord: null,
    ...over,
  } as AdminAttachmentRecord;
}
const supervised = (profileId: string, over: Partial<AdminAttachmentRecord> = {}) =>
  attachment({
    universitySupervisorId: profileId,
    universitySupervisor: { id: profileId, staffId: "S-1", title: "Dr", user: { name: `Supervisor ${profileId}` } },
    ...over,
  });

class FakeRepo implements AttachmentRepository {
  items = new Map<string, AdminAttachmentRecord>();
  supervisors = new Map<string, { userStatus: string; hasRole: boolean }>([
    ["uni-sup-1", { userStatus: "ACTIVE", hasRole: true }],
    ["uni-sup-2", { userStatus: "ACTIVE", hasRole: true }],
  ]);
  calls: string[] = [];

  async lockById(_tx: Tx, id: string) {
    this.calls.push(`lock:${id}`);
    const row = this.items.get(id);
    return row ? { ...row } : null;
  }
  async findAdminById(_tx: Tx, id: string) {
    const row = this.items.get(id);
    return row ? { ...row } : null;
  }
  async listAdmin(_tx: Tx, filter: AdminAttachmentFilter) {
    return [...this.items.values()]
      .filter((r) => !filter.status || r.status === filter.status)
      .filter((r) => !filter.studentId || r.studentId === filter.studentId)
      .filter((r) => !filter.organizationId || r.organizationId === filter.organizationId)
      .filter((r) => !filter.universitySupervisorId || r.universitySupervisorId === filter.universitySupervisorId)
      .filter((r) => !filter.unassigned || r.universitySupervisorId === null)
      .slice(0, filter.limit)
      .map((r) => ({ ...r }));
  }
  private asStudentRecord(row: AdminAttachmentRecord): StudentAttachmentRecord {
    return {
      ...row,
      organizationSupervisor: { user: { name: row.organizationSupervisor.user.name } },
      universitySupervisor: row.universitySupervisor ? { user: { name: row.universitySupervisor.user.name } } : null,
    } as unknown as StudentAttachmentRecord;
  }
  async findOwned(_tx: Tx, studentId: string, id: string) {
    const row = this.items.get(id);
    return row && row.studentId === studentId ? this.asStudentRecord(row) : null;
  }
  async listOwned(_tx: Tx, studentId: string, filter: StudentAttachmentFilter) {
    return [...this.items.values()]
      .filter((r) => r.studentId === studentId && (!filter.status || r.status === filter.status))
      .slice(0, filter.limit)
      .map((r) => this.asStudentRecord(r));
  }
  async lockUniversitySupervisorForShare(_tx: Tx, profileId: string) {
    this.calls.push(`supLock:${profileId}`);
    return this.supervisors.get(profileId) ?? null;
  }
  async assignUniversitySupervisor(_tx: Tx, input: { id: string; profileId: string }) {
    const row = this.items.get(input.id);
    if (!row || !ASSIGNABLE.includes(row.status)) return false;
    this.items.set(input.id, {
      ...row,
      universitySupervisorId: input.profileId,
      universitySupervisor: {
        id: input.profileId,
        staffId: "S-1",
        title: "Dr",
        user: { name: `Supervisor ${input.profileId}` },
      },
    } as AdminAttachmentRecord);
    return true;
  }
}

function build(initial: AdminAttachmentRecord[] = []) {
  const repo = new FakeRepo();
  initial.forEach((r) => repo.items.set(r.id, r));
  const events: AuditEvent[] = [];
  let auditFails = false;
  const audit = {
    record: async (_tx: Tx, event: AuditEvent) => {
      if (auditFails) throw new Error("audit unavailable");
      events.push(event);
    },
  };
  const notifications = createTestNotificationEmitter();
  const runTx: TxRunner = async (fn) => {
    const snapshot = new Map([...repo.items].map(([key, value]) => [key, { ...value }]));
    const count = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.items = snapshot;
      events.length = count;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  return {
    service: new AttachmentService({ repo, audit, runTx, notifications: notifications.emitter }),
    repo,
    events,
    notifications: notifications.events,
    notificationEmitter: notifications.emitter,
    failAudit: () => (auditFails = true),
  };
}

describe("AttachmentService.assignUniversitySupervisor", () => {
  it("assigns a first supervisor, locking the attachment before the supervisor, and audits it", async () => {
    const { service, repo, events, notifications } = build([attachment()]);
    const view = await service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" });
    expect(view.universitySupervisor).toMatchObject({ id: "uni-sup-1", name: "Supervisor uni-sup-1" });
    expect(repo.items.get("att-1")?.universitySupervisorId).toBe("uni-sup-1");
    expect(events).toEqual([
      expect.objectContaining({
        action: "ATTACHMENT_SUPERVISOR_ASSIGNED",
        actorUserId: admin.userId,
        targetType: "Attachment",
        targetId: "att-1",
        metadata: { fromSupervisorId: null, toSupervisorId: "uni-sup-1", status: "CONFIRMED" },
      }),
    ]);
    expect(repo.calls.indexOf("lock:att-1")).toBeLessThan(repo.calls.indexOf("supLock:uni-sup-1"));
    expect(notifications[0]).toMatchObject({
      key: "UNIVERSITY_SUPERVISOR_ASSIGNED",
      params: {
        recipientUserIds: ["student-user-att-1", "university-user-att-1"],
        actorUserId: admin.userId,
        entityId: "att-1",
      },
    });
  });

  it("reassigns to another supervisor and records both ids", async () => {
    const { service, repo, events } = build([supervised("uni-sup-1", { status: "ACTIVE" })]);
    await service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-2" });
    expect(repo.items.get("att-1")?.universitySupervisorId).toBe("uni-sup-2");
    expect(events[0]?.metadata).toEqual({ fromSupervisorId: "uni-sup-1", toSupervisorId: "uni-sup-2", status: "ACTIVE" });
  });

  it("is a no-op, with no audit event and no supervisor lock, when the supervisor is unchanged", async () => {
    const { service, repo, events } = build([supervised("uni-sup-1")]);
    await service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" });
    expect(events).toHaveLength(0);
    expect(repo.calls.some((call) => call.startsWith("supLock"))).toBe(false);
  });

  it.each(ASSIGNABLE)("allows assignment while the attachment is %s", async (status) => {
    const { service } = build([attachment({ status })]);
    await expect(
      service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).resolves.toMatchObject({ status });
  });

  it.each(["COMPLETED", "ENDED_EARLY"] as const)("refuses assignment while the attachment is %s", async (status) => {
    const { service, repo, events } = build([attachment({ status })]);
    await expect(
      service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow(/Cannot assign/);
    expect(repo.items.get("att-1")?.universitySupervisorId).toBeNull();
    expect(events).toHaveLength(0);
  });

  it("refuses an unknown supervisor profile", async () => {
    const { service, repo } = build([attachment()]);
    await expect(
      service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "missing" }),
    ).rejects.toThrow();
    expect(repo.items.get("att-1")?.universitySupervisorId).toBeNull();
  });

  it.each(["PENDING_VERIFICATION", "DEACTIVATED"])("refuses a supervisor whose account is %s", async (userStatus) => {
    const { service, repo } = build([attachment()]);
    repo.supervisors.set("uni-sup-1", { userStatus, hasRole: true });
    await expect(
      service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow(/not active/);
    expect(repo.items.get("att-1")?.universitySupervisorId).toBeNull();
  });

  it("refuses a user who no longer holds the UNIVERSITY_SUPERVISOR role", async () => {
    const { service, repo } = build([attachment()]);
    repo.supervisors.set("uni-sup-1", { userStatus: "ACTIVE", hasRole: false });
    await expect(
      service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow(/not active/);
  });

  it("returns 404 for an unknown attachment", async () => {
    const { service } = build();
    await expect(
      service.assignUniversitySupervisor(admin, "missing", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow(/not found/i);
  });

  it("denies non-admin actors", async () => {
    const { service } = build([attachment()]);
    await expect(
      service.assignUniversitySupervisor(student, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow();
    await expect(
      service.assignUniversitySupervisor(orgSupervisor, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow();
  });

  it("rolls the assignment back when the audit write fails", async () => {
    const { service, repo, events, failAudit } = build([attachment()]);
    failAudit();
    await expect(
      service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow(/audit unavailable/);
    expect(repo.items.get("att-1")?.universitySupervisorId).toBeNull();
    expect(events).toHaveLength(0);
  });

  it("rolls the assignment and audit back when the notification write fails", async () => {
    const { service, repo, events, notificationEmitter } = build([attachment()]);
    notificationEmitter.emit = async () => {
      throw new Error("notification unavailable");
    };
    await expect(
      service.assignUniversitySupervisor(admin, "att-1", { universitySupervisorId: "uni-sup-1" }),
    ).rejects.toThrow(/notification unavailable/);
    expect(repo.items.get("att-1")?.universitySupervisorId).toBeNull();
    expect(events).toHaveLength(0);
  });
});

describe("AttachmentService Admin reads", () => {
  const world = () => [
    attachment({ id: "att-1" }),
    supervised("uni-sup-1", { id: "att-2", status: "ACTIVE" }),
    attachment({ id: "att-3", studentId: "student-profile-2" }),
    attachment({ id: "att-4", organizationId: "org-2" }),
  ];

  it("lists with status, student, organization, supervisor and unassigned filters", async () => {
    const { service } = build(world());
    const ids = async (filter: AdminAttachmentFilter) =>
      (await service.listAdmin(admin, filter)).map((view) => view.id).sort();
    expect(await ids({ limit: 10 })).toEqual(["att-1", "att-2", "att-3", "att-4"]);
    expect(await ids({ limit: 10, status: "ACTIVE" })).toEqual(["att-2"]);
    expect(await ids({ limit: 10, studentId: "student-profile-2" })).toEqual(["att-3"]);
    expect(await ids({ limit: 10, organizationId: "org-2" })).toEqual(["att-4"]);
    expect(await ids({ limit: 10, universitySupervisorId: "uni-sup-1" })).toEqual(["att-2"]);
    expect(await ids({ limit: 10, unassigned: true })).toEqual(["att-1", "att-3", "att-4"]);
  });

  it("shows student identity and academics, supervisors, and a null termination", async () => {
    const { service } = build([supervised("uni-sup-1")]);
    const view = await service.getAdmin(admin, "att-1");
    expect(view.student).toMatchObject({
      name: "Jane Student",
      email: "jane@example.test",
      registrationNumber: "CIT-221-029/2024",
      yearOfStudy: 3,
    });
    expect(view.student).not.toHaveProperty("phone");
    expect(view).toMatchObject({
      organization: { id: "org-1", name: "Acme Ltd" },
      organizationSupervisor: { id: "org-sup-1", name: "Olive Org" },
      universitySupervisor: { id: "uni-sup-1", staffId: "S-1", title: "Dr" },
      termination: null,
      reportingPeriodLengthDays: 7,
    });
  });

  it("returns 404 for an unknown attachment", async () => {
    const { service } = build();
    await expect(service.getAdmin(admin, "missing")).rejects.toThrow(/not found/i);
  });

  it("denies non-admin actors", async () => {
    const { service } = build(world());
    await expect(service.listAdmin(student, { limit: 10 })).rejects.toThrow();
    await expect(service.getAdmin(orgSupervisor, "att-1")).rejects.toThrow();
  });
});

describe("AttachmentService student reads", () => {
  const world = () => [
    attachment({ id: "att-1" }),
    attachment({ id: "att-2", status: "COMPLETED", outcome: "SATISFACTORY" }),
    attachment({ id: "att-3", studentId: "student-profile-2" }),
  ];

  it("lists only the student's own attachments, optionally by status", async () => {
    const { service } = build(world());
    expect((await service.listMine(student, { limit: 10 })).map((view) => view.id).sort()).toEqual(["att-1", "att-2"]);
    expect((await service.listMine(student, { limit: 10, status: "COMPLETED" })).map((view) => view.id)).toEqual([
      "att-2",
    ]);
  });

  it("shows supervisor names and the outcome but no ids, contact details or student block", async () => {
    const { service } = build([supervised("uni-sup-1", { status: "COMPLETED", outcome: "SATISFACTORY" })]);
    const view = await service.getMine(student, "att-1");
    expect(view).toMatchObject({
      status: "COMPLETED",
      outcome: "SATISFACTORY",
      organizationSupervisorName: "Olive Org",
      universitySupervisorName: "Supervisor uni-sup-1",
      organization: { id: "org-1", name: "Acme Ltd" },
    });
    expect(view).not.toHaveProperty("student");
    expect(view).not.toHaveProperty("universitySupervisorId");
    expect(view).not.toHaveProperty("organizationSupervisorId");
  });

  it("returns 404 for another student's attachment and for a missing one", async () => {
    const { service } = build(world());
    await expect(service.getMine(otherStudent, "att-1")).rejects.toThrow(/not found/i);
    await expect(service.getMine(student, "missing")).rejects.toThrow(/not found/i);
  });

  it("denies admins and students without a profile", async () => {
    const { service } = build(world());
    await expect(service.listMine(admin, { limit: 10 })).rejects.toThrow();
    await expect(service.getMine(studentWithoutProfile, "att-1")).rejects.toThrow();
  });
});

describe("attachment validation", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";

  it("validates the assignment body strictly", () => {
    expect(assignSupervisorBodySchema.safeParse({ universitySupervisorId: uuid }).success).toBe(true);
    expect(assignSupervisorBodySchema.safeParse({ universitySupervisorId: "nope" }).success).toBe(false);
    expect(assignSupervisorBodySchema.safeParse({}).success).toBe(false);
    expect(assignSupervisorBodySchema.safeParse({ universitySupervisorId: uuid, status: "ACTIVE" }).success).toBe(false);
  });

  it("validates Admin list queries, including unassigned", () => {
    expect(adminAttachmentListQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(adminAttachmentListQuerySchema.parse({ unassigned: "true" })).toMatchObject({ unassigned: true });
    expect(adminAttachmentListQuerySchema.safeParse({ unassigned: "false" }).success).toBe(false);
    expect(adminAttachmentListQuerySchema.safeParse({ unassigned: "true", universitySupervisorId: uuid }).success).toBe(
      false,
    );
    expect(adminAttachmentListQuerySchema.safeParse({ status: "BOGUS" }).success).toBe(false);
  });

  it("validates student list queries", () => {
    expect(studentAttachmentListQuerySchema.parse({ status: "ACTIVE" })).toMatchObject({ status: "ACTIVE", limit: 50 });
    expect(studentAttachmentListQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});
