import { Prisma, type EvaluationCriterion } from "@prisma/client";
import { describe, expect, it } from "vitest";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { AuditEvent, AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { EvaluationCriterionRepository } from "../../src/modules/evaluation-criterion/evaluation-criteria.repository";
import { EvaluationCriteriaService } from "../../src/modules/evaluation-criterion/evaluation-criteria.service";
import type { EvaluationTypeName } from "../../src/modules/evaluation-criterion/evaluation-criteria.seed-data";

const actor = (userId: string, roles: string[]): ActorContext =>
  ({ userId, status: "ACTIVE", roles: new Set(roles), profileIds: { organizationSupervisor: [] } }) as ActorContext;
const admin = actor("admin-1", ["ADMIN"]);
const student = actor("student-1", ["STUDENT"]);

function criterion(
  id: string,
  code: string,
  type: EvaluationTypeName,
  weight: string,
  values: Partial<EvaluationCriterion> = {},
): EvaluationCriterion {
  return {
    id,
    code,
    name: `${code} name`,
    weight: new Prisma.Decimal(weight),
    evaluationType: type,
    isActive: true,
    sortOrder: 0,
    createdByUserId: null,
    createdAt: new Date(0),
    ...values,
  };
}

class FakeRepository implements EvaluationCriterionRepository {
  rows = new Map<string, EvaluationCriterion>();
  referenced = new Set<string>();
  calls: string[] = [];
  insertError: Error | null = null;
  private nextId = 1;

  async lockType(_tx: Tx, type: EvaluationTypeName) { this.calls.push(`lock:${type}`); }
  async findActiveByType(_tx: Tx, type: EvaluationTypeName) {
    this.calls.push("read");
    return [...this.rows.values()]
      .filter((row) => row.evaluationType === type && row.isActive)
      .sort((a, b) => a.code.localeCompare(b.code));
  }
  async findByCodes(_tx: Tx, codes: readonly string[]) {
    return [...this.rows.values()].filter((row) => codes.includes(row.code));
  }
  async insert(_tx: Tx, input: { code: string; name: string; weight: string; evaluationType: EvaluationTypeName; createdByUserId: string }) {
    if (this.insertError) throw this.insertError;
    const row = criterion(`criterion-${this.nextId++}`, input.code, input.evaluationType, input.weight, {
      name: input.name,
      createdByUserId: input.createdByUserId,
    });
    this.rows.set(row.id, row);
    return row;
  }
  async update(_tx: Tx, id: string, input: { name: string; weight: string }) {
    const row = this.rows.get(id)!;
    this.rows.set(id, { ...row, name: input.name, weight: new Prisma.Decimal(input.weight), isActive: true });
  }
  async deactivate(_tx: Tx, ids: readonly string[]) {
    for (const id of ids) this.rows.set(id, { ...this.rows.get(id)!, isActive: false });
  }
  async referencedIds(_tx: Tx, ids: readonly string[]) {
    return new Set(ids.filter((id) => this.referenced.has(id)));
  }
  async activeTotalHundredths(_tx: Tx, type: EvaluationTypeName) {
    return [...this.rows.values()]
      .filter((row) => row.evaluationType === type && row.isActive)
      .reduce((sum, row) => sum + Number(row.weight.toFixed(2).replace(".", "")), 0);
  }
}

function build(initial: EvaluationCriterion[] = []) {
  const repo = new FakeRepository();
  for (const row of initial) repo.rows.set(row.id, row);
  const events: AuditEvent[] = [];
  let auditFails = false;
  const audit: AuditRepository = {
    record: async (_tx, event) => {
      if (auditFails) throw new Error("audit unavailable");
      events.push(event);
    },
  };
  const runTx: TxRunner = async (fn) => {
    const snapshot = new Map([...repo.rows].map(([id, row]) => [id, { ...row }]));
    const count = events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.rows = snapshot;
      events.length = count;
      throw error;
    }
  };
  return {
    service: new EvaluationCriteriaService({ repo, audit, runTx }),
    repo,
    events,
    failAudit: () => { auditFails = true; },
  };
}

const makeSet = (...items: [string, string, string][]) => ({
  criteria: items.map(([code, name, weight]) => ({ code, name, weight })),
});
const industry = makeSet(["IND_A", "Criterion A", "60.00"], ["IND_B", "Criterion B", "40.00"]);

describe("EvaluationCriteriaService", () => {
  it("creates an active set under a type lock and audits its creator", async () => {
    const { service, repo, events } = build();
    const result = await service.replaceActiveSet(admin, "INDUSTRY", industry);

    expect(result.map((row) => row.code)).toEqual(["IND_A", "IND_B"]);
    expect(repo.calls[0]).toBe("lock:INDUSTRY");
    expect([...repo.rows.values()].every((row) => row.createdByUserId === admin.userId)).toBe(true);
    expect(events[0]).toMatchObject({
      action: "EVALUATION_CRITERIA_REPLACED",
      metadata: { created: ["IND_A", "IND_B"], total: "100.00" },
    });
  });

  it("updates and deactivates only this type and never deletes omitted criteria", async () => {
    const { service, repo } = build([
      criterion("i1", "IND_A", "INDUSTRY", "50.00", { name: "Criterion A" }),
      criterion("i2", "IND_OLD", "INDUSTRY", "50.00"),
      criterion("f1", "FIN_X", "FINAL", "100.00"),
    ]);

    await service.replaceActiveSet(admin, "INDUSTRY", industry);

    expect(repo.rows.get("i1")?.weight.toFixed(2)).toBe("60.00");
    expect(repo.rows.get("i2")?.isActive).toBe(false);
    expect(repo.rows.get("i2")).toBeDefined();
    expect(repo.rows.get("f1")?.isActive).toBe(true);
    expect([...repo.rows.values()].some((row) => row.code === "IND_B" && row.isActive)).toBe(true);
  });

  it("blocks edits to referenced criteria but permits unchanged references to be retained", async () => {
    const { service, repo } = build([
      criterion("i1", "IND_A", "INDUSTRY", "50.00", { name: "Criterion A" }),
      criterion("i2", "IND_B", "INDUSTRY", "50.00", { name: "Criterion B" }),
    ]);
    repo.referenced.add("i1");
    await expect(service.replaceActiveSet(admin, "INDUSTRY", industry)).rejects.toMatchObject({ status: 409 });
    expect(repo.rows.get("i1")?.weight.toFixed(2)).toBe("50.00");

    const unchanged = build([
      criterion("i3", "IND_A", "INDUSTRY", "100.00", { name: "Criterion A" }),
      criterion("i4", "IND_B", "INDUSTRY", "0.00", { name: "Criterion B" }),
    ]);
    unchanged.repo.referenced.add("i3").add("i4");
    await unchanged.service.replaceActiveSet(admin, "INDUSTRY", makeSet(["IND_A", "Criterion A", "100.00"]));
    expect(unchanged.repo.rows.get("i3")?.isActive).toBe(true);
    expect(unchanged.repo.rows.get("i4")?.isActive).toBe(false);
  });

  it("does not audit identical sets and rolls back changes on audit failure", async () => {
    const { service, events } = build([
      criterion("i1", "IND_A", "INDUSTRY", "60.00", { name: "Criterion A" }),
      criterion("i2", "IND_B", "INDUSTRY", "40.00", { name: "Criterion B" }),
    ]);
    await service.replaceActiveSet(admin, "INDUSTRY", industry);
    expect(events).toHaveLength(0);

    const failing = build([criterion("i3", "IND_OLD", "INDUSTRY", "100.00")]);
    failing.failAudit();
    await expect(failing.service.replaceActiveSet(admin, "INDUSTRY", industry)).rejects.toThrow("audit unavailable");
    expect(failing.repo.rows.get("i3")?.isActive).toBe(true);
    expect(failing.events).toHaveLength(0);
  });

  it("maps cross-type codes and unique-code races to conflicts", async () => {
    const { service, repo } = build([criterion("f1", "IND_A", "FINAL", "100.00")]);
    await expect(service.replaceActiveSet(admin, "INDUSTRY", industry)).rejects.toMatchObject({ status: 409 });

    const race = build();
    race.repo.insertError = new Prisma.PrismaClientKnownRequestError("duplicate", {
      code: "P2002",
      clientVersion: "test",
    });
    await expect(race.service.replaceActiveSet(admin, "INDUSTRY", industry)).rejects.toMatchObject({ status: 409 });
  });

  it("validates before database work and denies non-admin users", async () => {
    const { service, repo } = build();
    await expect(service.replaceActiveSet(student, "INDUSTRY", industry)).rejects.toMatchObject({ status: 403 });
    await expect(
      service.replaceActiveSet(admin, "INDUSTRY", makeSet(["IND_A", "A", "50.00"])),
    ).rejects.toMatchObject({ status: 400 });
    expect(repo.calls).toHaveLength(0);
  });
});
