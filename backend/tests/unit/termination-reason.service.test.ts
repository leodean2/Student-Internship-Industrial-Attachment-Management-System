import { Prisma, type TerminationReasonCategory } from "@prisma/client";
import { describe, expect, it } from "vitest";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { TerminationReasonRepository } from "../../src/modules/termination-reason/termination-reason.repository";
import { TerminationReasonService } from "../../src/modules/termination-reason/termination-reason.service";
import {
  createBodySchema,
  listQuerySchema,
  updateBodySchema,
} from "../../src/modules/termination-reason/termination-reason.validation";

const actor = (userId: string, roles: string[]): ActorContext =>
  ({ userId, status: "ACTIVE", roles: new Set(roles), profileIds: { organizationSupervisor: [] } }) as ActorContext;
const admin = actor("admin-1", ["ADMIN"]);
const student = actor("student-1", ["STUDENT"]);

function reason(overrides: Partial<TerminationReasonCategory> = {}): TerminationReasonCategory {
  return {
    id: "trc1",
    code: "MISCONDUCT",
    name: "Misconduct",
    isActive: true,
    requiresAdminClearanceForReapplication: false,
    createdByUserId: null,
    createdAt: new Date(0),
    ...overrides,
  };
}

class FakeRepository implements TerminationReasonRepository {
  rows = new Map<string, TerminationReasonCategory>();
  usedIds = new Set<string>();
  insertError: Error | null = null;
  lockCalls = 0;
  private nextId = 1;

  async list(_tx: Tx, query: { isActive?: boolean; limit: number }) {
    return [...this.rows.values()]
      .filter((row) => query.isActive === undefined || row.isActive === query.isActive)
      .slice(0, query.limit);
  }
  async findById(_tx: Tx, id: string) { return this.rows.get(id) ?? null; }
  async lockById(_tx: Tx, id: string) {
    this.lockCalls += 1;
    return this.rows.get(id) ?? null;
  }
  async hasTerminationRecords(_tx: Tx, id: string) { return this.usedIds.has(id); }
  async insert(_tx: Tx, input: {
    code: string;
    name: string;
    requiresAdminClearanceForReapplication: boolean;
    createdByUserId: string;
  }) {
    if (this.insertError) throw this.insertError;
    const created = reason({ id: `new-${this.nextId++}`, ...input });
    this.rows.set(created.id, created);
    return created;
  }
  async update(_tx: Tx, id: string, data: { name?: string; requiresAdminClearanceForReapplication?: boolean }) {
    const current = this.rows.get(id);
    if (!current) return false;
    this.rows.set(id, { ...current, ...data });
    return true;
  }
  async setActive(_tx: Tx, id: string, active: boolean) {
    const current = this.rows.get(id);
    if (!current || current.isActive === active) return false;
    this.rows.set(id, { ...current, isActive: active });
    return true;
  }
}

function build(initial: TerminationReasonCategory[] = []) {
  const repo = new FakeRepository();
  initial.forEach((row) => repo.rows.set(row.id, row));
  const events: AuditEvent[] = [];
  let auditFails = false;
  const runTx: TxRunner = async (fn) => {
    const snapshot = new Map([...repo.rows].map(([id, row]) => [id, { ...row }]));
    const eventCount = events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.rows = snapshot;
      events.length = eventCount;
      throw error;
    }
  };
  const service = new TerminationReasonService({
    repo,
    audit: {
      record: async (_tx, event) => {
        if (auditFails) throw new Error("audit unavailable");
        events.push(event);
      },
    },
    runTx,
  });
  return { service, repo, events, failAudit: () => { auditFails = true; } };
}

describe("TerminationReasonService", () => {
  it("creates an active reason attributed to the admin and audits it", async () => {
    const { service, repo, events } = build();
    const created = await service.create(admin, {
      code: "ABSENCE",
      name: "Prolonged absence",
      requiresAdminClearanceForReapplication: true,
    });
    expect(repo.rows.get(created.id)).toMatchObject({
      code: "ABSENCE",
      createdByUserId: admin.userId,
      isActive: true,
    });
    expect(events[0]).toMatchObject({ action: "TERMINATION_REASON_CREATED", targetId: created.id });
  });

  it("maps duplicate codes to a conflict", async () => {
    const { service, repo } = build();
    repo.insertError = new Prisma.PrismaClientKnownRequestError("duplicate", {
      code: "P2002",
      clientVersion: "test",
    });
    await expect(
      service.create(admin, {
        code: "MISCONDUCT",
        name: "Misconduct",
        requiresAdminClearanceForReapplication: false,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("updates only supplied fields and treats unchanged values as a no-op", async () => {
    const { service, repo, events } = build([reason()]);
    await service.update(admin, "trc1", { requiresAdminClearanceForReapplication: true });
    expect(repo.rows.get("trc1")).toMatchObject({ name: "Misconduct", requiresAdminClearanceForReapplication: true });
    expect(events[0]?.metadata).toMatchObject({
      changes: { requiresAdminClearanceForReapplication: { from: false, to: true } },
    });

    await service.update(admin, "trc1", { name: "Misconduct" });
    expect(events).toHaveLength(1);
  });

  it("freezes the clearance flag after first use while still allowing a name update", async () => {
    const { service, repo, events } = build([reason()]);
    repo.usedIds.add("trc1");

    await expect(
      service.update(admin, "trc1", { requiresAdminClearanceForReapplication: true }),
    ).rejects.toMatchObject({ status: 409 });
    expect(repo.lockCalls).toBe(1);
    expect(repo.rows.get("trc1")?.requiresAdminClearanceForReapplication).toBe(false);

    await service.update(admin, "trc1", { name: "Updated reason" });
    expect(repo.rows.get("trc1")?.name).toBe("Updated reason");
    expect(events).toHaveLength(1);
  });

  it("deactivates and reactivates reasons, rejecting repeated transitions", async () => {
    const { service, repo, events } = build([reason()]);
    await service.deactivate(admin, "trc1");
    expect(repo.rows.get("trc1")?.isActive).toBe(false);
    await expect(service.deactivate(admin, "trc1")).rejects.toMatchObject({ status: 409 });
    await service.reactivate(admin, "trc1");
    expect(repo.rows.get("trc1")?.isActive).toBe(true);
    await expect(service.reactivate(admin, "trc1")).rejects.toMatchObject({ status: 409 });
    expect(events.map((event) => event.action)).toEqual([
      "TERMINATION_REASON_DEACTIVATED",
      "TERMINATION_REASON_REACTIVATED",
    ]);
  });

  it("denies non-admins, reports missing ids, and rolls back when auditing fails", async () => {
    const { service, repo, events, failAudit } = build([reason()]);
    await expect(service.get(admin, "missing")).rejects.toMatchObject({ status: 404 });
    await expect(service.update(student, "trc1", { name: "Other name" })).rejects.toMatchObject({ status: 403 });
    failAudit();
    await expect(service.deactivate(admin, "trc1")).rejects.toThrow("audit unavailable");
    expect(repo.rows.get("trc1")?.isActive).toBe(true);
    expect(events).toHaveLength(0);
  });
});

describe("termination reason validation", () => {
  it("validates create, partial update, and list inputs", () => {
    expect(createBodySchema.parse({ code: "ABSENCE", name: " Prolonged absence " })).toEqual({
      code: "ABSENCE",
      name: "Prolonged absence",
      requiresAdminClearanceForReapplication: false,
    });
    expect(createBodySchema.safeParse({ code: "absence", name: "Prolonged absence" }).success).toBe(false);
    expect(createBodySchema.safeParse({ code: "ABSENCE", name: "x" }).success).toBe(false);
    expect(createBodySchema.safeParse({ code: "ABSENCE", name: "Valid name", extra: 1 }).success).toBe(false);
    expect(updateBodySchema.safeParse({}).success).toBe(false);
    expect(updateBodySchema.safeParse({ code: "NEWCODE" }).success).toBe(false);
    expect(listQuerySchema.parse({ isActive: "false" })).toMatchObject({ isActive: false, limit: 50 });
  });
});
