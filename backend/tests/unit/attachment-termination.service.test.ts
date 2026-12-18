import { describe, expect, it } from "vitest";
import { Prisma, type AttachmentStatus, type TerminationInitiator } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type {
  AdminTerminationFilter,
  AdminTerminationRecord,
  AttachmentForTermination,
  CategoryForTermination,
  TerminationForClearance,
  TerminationRepository,
} from "../../src/modules/attachment-termination/termination.repository";
import { TerminationService } from "../../src/modules/attachment-termination/termination.service";
import {
  adminTerminationListQuerySchema,
  terminateBodySchema,
} from "../../src/modules/attachment-termination/termination.validation";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const NOW = new Date("2026-11-20T10:00:00.000Z");

const actorOf = (
  userId: string,
  roles: string[],
  profileIds: {
    student?: string;
    universitySupervisor?: string;
    organizationSupervisor?: { profileId: string; organizationId: string }[];
  } = {},
): ActorContext =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { organizationSupervisor: [], ...profileIds },
  }) as unknown as ActorContext;
const student = actorOf("user-student-1", ["STUDENT"], { student: "student-profile-1" });
const otherStudent = actorOf("user-student-2", ["STUDENT"], { student: "student-profile-2" });
const studentWithoutProfile = actorOf("user-student-3", ["STUDENT"]);
const orgSupervisor = actorOf("user-org-1", ["ORGANIZATION_SUPERVISOR"], {
  organizationSupervisor: [{ profileId: "org-sup-1", organizationId: "org-1" }],
});
const otherOrgSupervisor = actorOf("user-org-9", ["ORGANIZATION_SUPERVISOR"], {
  organizationSupervisor: [{ profileId: "org-sup-9", organizationId: "org-1" }],
});
const uniSupervisor = actorOf("user-uni-1", ["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "uni-sup-1" });
const otherUniSupervisor = actorOf("user-uni-9", ["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "uni-sup-9" });
const admin = actorOf("admin-1", ["ADMIN"]);

const attachment = (over: Partial<AttachmentForTermination> = {}): AttachmentForTermination => ({
  id: "att-1",
  status: "ACTIVE",
  studentId: "student-profile-1",
  organizationSupervisorId: "org-sup-1",
  universitySupervisorId: "uni-sup-1",
  ...over,
});

interface FakeTermination {
  id: string;
  attachmentId: string;
  reasonCategoryId: string;
  initiatedByUserId: string;
  initiatedByType: TerminationInitiator;
  reasonDescription: string;
  terminatedAt: Date;
  clearanceGrantedAt: Date | null;
  clearanceGrantedByAdminId: string | null;
}

class FakeRepo implements TerminationRepository {
  attachments = new Map<string, AttachmentForTermination>();
  categories = new Map<string, CategoryForTermination>([
    ["cat-1", { id: "cat-1", isActive: true, requiresAdminClearanceForReapplication: false }],
    ["cat-clearance", { id: "cat-clearance", isActive: true, requiresAdminClearanceForReapplication: true }],
    ["cat-off", { id: "cat-off", isActive: false, requiresAdminClearanceForReapplication: false }],
  ]);
  terminations = new Map<string, FakeTermination>();
  insertError: Error | null = null;
  failStatusUpdate = false;
  calls: string[] = [];
  private next = 1;

  async lockAttachment(_tx: Tx, id: string) {
    this.calls.push(`lock:${id}`);
    const row = this.attachments.get(id);
    return row ? { ...row } : null;
  }
  async lockCategoryForShare(_tx: Tx, id: string) {
    this.calls.push(`categoryLock:${id}`);
    const row = this.categories.get(id);
    return row ? { ...row } : null;
  }
  async insertTermination(
    _tx: Tx,
    input: {
      attachmentId: string;
      reasonCategoryId: string;
      initiatedByUserId: string;
      initiatedByType: TerminationInitiator;
      reasonDescription: string;
    },
  ) {
    if (this.insertError) throw this.insertError;
    this.calls.push("insertTermination");
    const created: FakeTermination = {
      id: `term-${this.next++}`,
      ...input,
      terminatedAt: NOW,
      clearanceGrantedAt: null,
      clearanceGrantedByAdminId: null,
    };
    this.terminations.set(input.attachmentId, created);
    return { id: created.id, terminatedAt: created.terminatedAt };
  }
  async markEndedEarly(_tx: Tx, attachmentId: string) {
    if (this.failStatusUpdate) return false;
    const row = this.attachments.get(attachmentId);
    if (!row || !(["CONFIRMED", "ACTIVE"] as AttachmentStatus[]).includes(row.status)) return false;
    this.attachments.set(attachmentId, { ...row, status: "ENDED_EARLY" });
    return true;
  }
  async lockTermination(_tx: Tx, attachmentId: string): Promise<TerminationForClearance | null> {
    const row = this.terminations.get(attachmentId);
    if (!row) return null;
    return {
      id: row.id,
      attachmentId: row.attachmentId,
      reasonCategoryId: row.reasonCategoryId,
      clearanceGrantedAt: row.clearanceGrantedAt,
      requiresClearance: this.categories.get(row.reasonCategoryId)!.requiresAdminClearanceForReapplication,
    };
  }
  async grantClearance(_tx: Tx, input: { attachmentId: string; adminId: string }) {
    const row = this.terminations.get(input.attachmentId);
    if (!row || row.clearanceGrantedAt !== null) return false;
    this.terminations.set(input.attachmentId, {
      ...row,
      clearanceGrantedAt: NOW,
      clearanceGrantedByAdminId: input.adminId,
    });
    return true;
  }
  private toAdminRecord(row: FakeTermination): AdminTerminationRecord {
    const att = this.attachments.get(row.attachmentId)!;
    const category = this.categories.get(row.reasonCategoryId)!;
    return {
      ...row,
      reasonCategory: {
        id: category.id,
        code: category.id.toUpperCase(),
        name: `Category ${category.id}`,
        requiresAdminClearanceForReapplication: category.requiresAdminClearanceForReapplication,
      },
      attachment: {
        id: att.id,
        status: att.status,
        organization: { name: "Acme Ltd" },
        student: { id: att.studentId, registrationNumber: "CIT-221-029/2024", user: { name: "Jane Student" } },
      },
    } as AdminTerminationRecord;
  }
  async findAdminByAttachmentId(_tx: Tx, attachmentId: string) {
    const row = this.terminations.get(attachmentId);
    return row ? this.toAdminRecord(row) : null;
  }
  async listAdmin(_tx: Tx, filter: AdminTerminationFilter) {
    return [...this.terminations.values()]
      .filter((row) => {
        if (!filter.awaitingClearance) return true;
        return (
          row.clearanceGrantedAt === null &&
          this.categories.get(row.reasonCategoryId)!.requiresAdminClearanceForReapplication
        );
      })
      .slice(0, filter.limit)
      .map((row) => this.toAdminRecord(row));
  }
}

function build(initial: AttachmentForTermination[] = [attachment()]) {
  const repo = new FakeRepo();
  initial.forEach((row) => repo.attachments.set(row.id, row));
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
    const attachments = new Map([...repo.attachments].map(([key, value]) => [key, { ...value }]));
    const terminations = new Map([...repo.terminations].map(([key, value]) => [key, { ...value }]));
    const count = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.attachments = attachments;
      repo.terminations = terminations;
      events.length = count;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  return {
    service: new TerminationService({ repo, audit, runTx, notifications: notifications.emitter }),
    repo,
    events,
    notifications,
    failAudit: () => (auditFails = true),
  };
}

const input = (
  over: Partial<{ attachmentId: string; reasonCategoryId: string; reasonDescription: string }> = {},
) => ({
  attachmentId: "att-1",
  reasonCategoryId: "cat-1",
  reasonDescription: "The placement is no longer workable",
  ...over,
});

describe("TerminationService.terminate", () => {
  it("lets the student end their own CONFIRMED attachment, recording the record and the audit without the description", async () => {
    const { service, repo, events, notifications } = build([attachment({ status: "CONFIRMED" })]);
    const outcome = await service.terminate(student, input());
    expect(outcome).toEqual({
      attachmentId: "att-1",
      status: "ENDED_EARLY",
      initiatedByType: "STUDENT",
      terminatedAt: NOW,
      requiresAdminClearanceForReapplication: false,
    });
    expect(repo.attachments.get("att-1")?.status).toBe("ENDED_EARLY");
    expect(repo.terminations.get("att-1")).toMatchObject({
      initiatedByUserId: student.userId,
      initiatedByType: "STUDENT",
      reasonCategoryId: "cat-1",
      reasonDescription: "The placement is no longer workable",
    });
    expect(events).toEqual([
      expect.objectContaining({
        action: "ATTACHMENT_TERMINATED",
        actorUserId: student.userId,
        targetType: "Attachment",
        targetId: "att-1",
        metadata: {
          fromStatus: "CONFIRMED",
          toStatus: "ENDED_EARLY",
          initiatedByType: "STUDENT",
          reasonCategoryId: "cat-1",
          requiresAdminClearanceForReapplication: false,
        },
      }),
    ]);
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("workable");
    expect(notifications.events[0]).toMatchObject({
      key: "ATTACHMENT_TERMINATED",
      params: {
        recipientUserIds: ["student-user-att-1", "organization-user-att-1", "university-user-att-1"],
        actorUserId: student.userId,
        entityId: "att-1",
      },
    });
    expect(notifications.events).toHaveLength(1);
    expect(repo.calls.indexOf("lock:att-1")).toBeLessThan(repo.calls.indexOf("categoryLock:cat-1"));
  });

  it.each(["CONFIRMED", "ACTIVE"] as const)("ends an attachment that is %s", async (status) => {
    const { service, repo } = build([attachment({ status })]);
    await service.terminate(student, input());
    expect(repo.attachments.get("att-1")?.status).toBe("ENDED_EARLY");
  });

  it("lets the attachment's Organization Supervisor terminate as ORGANIZATION", async () => {
    const { service, repo } = build();
    const outcome = await service.terminate(orgSupervisor, input());
    expect(outcome.initiatedByType).toBe("ORGANIZATION");
    expect(repo.terminations.get("att-1")?.initiatedByUserId).toBe(orgSupervisor.userId);
  });

  it("hides the attachment from another organization supervisor", async () => {
    const { service, repo } = build();
    await expect(service.terminate(otherOrgSupervisor, input())).rejects.toThrow(/not found/i);
    expect(repo.terminations.size).toBe(0);
  });

  it("lets an Admin terminate as UNIVERSITY", async () => {
    const { service } = build();
    await expect(service.terminate(admin, input())).resolves.toMatchObject({ initiatedByType: "UNIVERSITY" });
  });

  it("classifies an actor with an Admin role as UNIVERSITY before their other roles", async () => {
    const { service } = build();
    const administratorStudent = actorOf("admin-1", ["ADMIN", "STUDENT"], { student: "student-profile-1" });
    await expect(service.terminate(administratorStudent, input())).resolves.toMatchObject({
      initiatedByType: "UNIVERSITY",
    });
  });

  it("lets the assigned University Supervisor terminate as UNIVERSITY", async () => {
    const { service } = build();
    await expect(service.terminate(uniSupervisor, input())).resolves.toMatchObject({ initiatedByType: "UNIVERSITY" });
  });

  it("hides the attachment from an unassigned University Supervisor", async () => {
    const { service, repo } = build();
    await expect(service.terminate(otherUniSupervisor, input())).rejects.toThrow(/not found/i);
    expect(repo.attachments.get("att-1")?.status).toBe("ACTIVE");
  });

  it("hides an unsupervised attachment from every University Supervisor", async () => {
    const { service } = build([attachment({ universitySupervisorId: null })]);
    await expect(service.terminate(uniSupervisor, input())).rejects.toThrow(/not found/i);
  });

  it("hides the attachment from another student and from a student without a profile", async () => {
    const { service, repo } = build();
    await expect(service.terminate(otherStudent, input())).rejects.toThrow(/not found/i);
    await expect(service.terminate(studentWithoutProfile, input())).rejects.toThrow(/not found/i);
    expect(repo.terminations.size).toBe(0);
  });

  it.each(["COMPLETION_PENDING", "COMPLETED", "ENDED_EARLY"] as const)(
    "refuses to terminate an attachment that is %s",
    async (status) => {
      const { service, repo, events, notifications } = build([attachment({ status })]);
      await expect(service.terminate(student, input())).rejects.toThrow(/Cannot terminate/);
      expect(repo.terminations.size).toBe(0);
      expect(events).toHaveLength(0);
      expect(notifications.events).toHaveLength(0);
    },
  );

  it("refuses an unknown or inactive reason category without writing anything", async () => {
    const { service, repo } = build();
    await expect(service.terminate(student, input({ reasonCategoryId: "missing" }))).rejects.toThrow();
    await expect(service.terminate(student, input({ reasonCategoryId: "cat-off" }))).rejects.toThrow();
    expect(repo.terminations.size).toBe(0);
    expect(repo.attachments.get("att-1")?.status).toBe("ACTIVE");
  });

  it("turns a duplicate termination (unique attachment) into a conflict", async () => {
    const { service, repo } = build();
    repo.insertError = new Prisma.PrismaClientKnownRequestError("duplicate", {
      code: "P2002",
      clientVersion: "test",
    });
    await expect(service.terminate(student, input())).rejects.toThrow(/already been terminated/);
    expect(repo.attachments.get("att-1")?.status).toBe("ACTIVE");
  });

  it("reports whether the category requires clearance before reapplying", async () => {
    const { service, notifications } = build();
    await expect(service.terminate(student, input({ reasonCategoryId: "cat-clearance" }))).resolves.toMatchObject({
      requiresAdminClearanceForReapplication: true,
    });
    expect(notifications.events[1]).toMatchObject({
      key: "ATTACHMENT_CLEARANCE_REQUIRED",
      params: {
        recipientUserIds: ["admin-user-1", "admin-user-2"],
        actorUserId: student.userId,
        entityId: "att-1",
        dedupeKey: "att-1",
      },
    });
  });

  it("rolls the record and the status back when the audit write fails", async () => {
    const { service, repo, events, failAudit } = build();
    failAudit();
    await expect(service.terminate(student, input())).rejects.toThrow(/audit unavailable/);
    expect(repo.terminations.size).toBe(0);
    expect(repo.attachments.get("att-1")?.status).toBe("ACTIVE");
    expect(events).toHaveLength(0);
  });

  it("rolls termination back when its notification write fails", async () => {
    const { service, repo, notifications } = build();
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.terminate(student, input())).rejects.toThrow("notification unavailable");
    expect(repo.terminations.size).toBe(0);
    expect(repo.attachments.get("att-1")?.status).toBe("ACTIVE");
  });

  it("rolls the termination record back when the conditional status update loses a race", async () => {
    const { service, repo, events } = build();
    repo.failStatusUpdate = true;
    await expect(service.terminate(student, input())).rejects.toThrow(/changed by someone else/i);
    expect(repo.terminations.size).toBe(0);
    expect(repo.attachments.get("att-1")?.status).toBe("ACTIVE");
    expect(events).toHaveLength(0);
  });
});

describe("TerminationService.grantClearance", () => {
  const terminated = async (category = "cat-clearance") => {
    const ctx = build();
    await ctx.service.terminate(student, input({ reasonCategoryId: category }));
    ctx.events.length = 0;
    ctx.notifications.events.length = 0;
    return ctx;
  };

  it("grants clearance for a clearance-requiring termination, recording the Admin and the time", async () => {
    const { service, repo, events, notifications } = await terminated();
    const view = await service.grantClearance(admin, "att-1");
    expect(view).toMatchObject({
      clearanceGrantedAt: NOW,
      clearanceGrantedByAdminId: admin.userId,
      requiresClearance: true,
    });
    expect(repo.terminations.get("att-1")).toMatchObject({
      clearanceGrantedAt: NOW,
      clearanceGrantedByAdminId: admin.userId,
    });
    expect(events).toEqual([
      expect.objectContaining({
        action: "ATTACHMENT_CLEARANCE_GRANTED",
        actorUserId: admin.userId,
        targetId: "att-1",
        metadata: { reasonCategoryId: "cat-clearance" },
      }),
    ]);
    expect(notifications.events[0]).toMatchObject({
      key: "ATTACHMENT_CLEARANCE_GRANTED",
      params: {
        recipientUserIds: ["student-user-att-1"],
        actorUserId: admin.userId,
        entityId: "att-1",
      },
    });
  });

  it("refuses a termination whose category does not require clearance", async () => {
    const { service, events } = await terminated("cat-1");
    await expect(service.grantClearance(admin, "att-1")).rejects.toThrow(/does not require clearance/);
    expect(events).toHaveLength(0);
  });

  it("refuses to grant clearance twice", async () => {
    const { service } = await terminated();
    await service.grantClearance(admin, "att-1");
    await expect(service.grantClearance(admin, "att-1")).rejects.toThrow(/already been granted/);
  });

  it("returns 404 when the attachment has no termination", async () => {
    const { service } = build();
    await expect(service.grantClearance(admin, "att-1")).rejects.toThrow(/not found/i);
  });

  it("denies non-admin actors", async () => {
    const { service } = await terminated();
    await expect(service.grantClearance(student, "att-1")).rejects.toThrow();
    await expect(service.grantClearance(uniSupervisor, "att-1")).rejects.toThrow();
  });

  it("rolls clearance back when the audit write fails", async () => {
    const { service, repo, failAudit } = await terminated();
    failAudit();
    await expect(service.grantClearance(admin, "att-1")).rejects.toThrow(/audit unavailable/);
    expect(repo.terminations.get("att-1")?.clearanceGrantedAt).toBeNull();
  });

  it("rolls clearance back when its notification write fails", async () => {
    const { service, repo, notifications } = await terminated();
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.grantClearance(admin, "att-1")).rejects.toThrow("notification unavailable");
    expect(repo.terminations.get("att-1")?.clearanceGrantedAt).toBeNull();
  });
});

describe("TerminationService.listAdmin", () => {
  it("lists all terminations or only those awaiting clearance", async () => {
    const { service } = build([
      attachment({ id: "att-1" }),
      attachment({ id: "att-2", studentId: "student-profile-2" }),
      attachment({ id: "att-3", studentId: "student-profile-3" }),
    ]);
    const studentTwo = actorOf("user-student-2", ["STUDENT"], { student: "student-profile-2" });
    const studentThree = actorOf("user-student-3", ["STUDENT"], { student: "student-profile-3" });
    await service.terminate(student, input({ attachmentId: "att-1", reasonCategoryId: "cat-1" }));
    await service.terminate(studentTwo, input({ attachmentId: "att-2", reasonCategoryId: "cat-clearance" }));
    await service.terminate(studentThree, input({ attachmentId: "att-3", reasonCategoryId: "cat-clearance" }));
    await service.grantClearance(admin, "att-3");

    const ids = async (filter: AdminTerminationFilter) =>
      (await service.listAdmin(admin, filter)).map((view) => view.attachmentId).sort();
    expect(await ids({ limit: 10 })).toEqual(["att-1", "att-2", "att-3"]);
    expect(await ids({ limit: 10, awaitingClearance: true })).toEqual(["att-2"]);
  });

  it("denies non-admin actors", async () => {
    const { service } = build();
    await expect(service.listAdmin(student, { limit: 10 })).rejects.toThrow();
  });
});

describe("termination validation", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";

  it("validates the terminate body", () => {
    expect(
      terminateBodySchema.safeParse({
        attachmentId: uuid,
        reasonCategoryId: "trc1",
        reasonDescription: "  Not workable any longer  ",
      }).success,
    ).toBe(true);
    expect(
      terminateBodySchema.parse({
        attachmentId: uuid,
        reasonCategoryId: "trc1",
        reasonDescription: "  Not workable any longer  ",
      }).reasonDescription,
    ).toBe("Not workable any longer");
    expect(
      terminateBodySchema.safeParse({
        attachmentId: "nope",
        reasonCategoryId: "trc1",
        reasonDescription: "Not workable any longer",
      }).success,
    ).toBe(false);
    expect(
      terminateBodySchema.safeParse({
        attachmentId: uuid,
        reasonCategoryId: "",
        reasonDescription: "Not workable any longer",
      }).success,
    ).toBe(false);
    expect(
      terminateBodySchema.safeParse({
        attachmentId: uuid,
        reasonCategoryId: "trc1",
        reasonDescription: "too short",
      }).success,
    ).toBe(false);
    expect(
      terminateBodySchema.safeParse({
        attachmentId: uuid,
        reasonCategoryId: "trc1",
        reasonDescription: "Not workable any longer",
        status: "ENDED_EARLY",
      }).success,
    ).toBe(false);
  });

  it("validates admin list queries", () => {
    expect(adminTerminationListQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(adminTerminationListQuerySchema.parse({ awaitingClearance: "true" })).toMatchObject({
      awaitingClearance: true,
    });
    expect(adminTerminationListQuerySchema.safeParse({ awaitingClearance: "false" }).success).toBe(false);
    expect(adminTerminationListQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});
