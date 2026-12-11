import type { ReportingScheduleConfig } from "@prisma/client";
import { describe, expect, it } from "vitest";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { ReportingScheduleRepository } from "../../src/modules/reporting-schedule/reporting-schedule.repository";
import { ReportingScheduleService } from "../../src/modules/reporting-schedule/reporting-schedule.service";
import { updateBodySchema } from "../../src/modules/reporting-schedule/reporting-schedule.validation";

const admin = { userId: "admin-1", status: "ACTIVE", roles: new Set(["ADMIN"]), profileIds: {} } as unknown as ActorContext;
const student = { userId: "student-1", status: "ACTIVE", roles: new Set(["STUDENT"]), profileIds: {} } as unknown as ActorContext;
const tx = {} as Tx;
const config = (offset: number): ReportingScheduleConfig =>
  ({ id: 1, submissionDeadlineOffsetDays: offset, updatedByUserId: null }) as ReportingScheduleConfig;

class FakeRepository implements ReportingScheduleRepository {
  constructor(public row: ReportingScheduleConfig | null) {}
  async find() { return this.row ? { ...this.row } : null; }
  async lock() { return this.find(); }
  async updateOffset(_tx: Tx, input: { offsetDays: number; updatedByUserId: string }) {
    this.row = { ...this.row!, submissionDeadlineOffsetDays: input.offsetDays, updatedByUserId: input.updatedByUserId };
    return { ...this.row };
  }
}

function build(row: ReportingScheduleConfig | null) {
  const repo = new FakeRepository(row);
  const events: AuditEvent[] = [];
  let auditFails = false;
  const runTx: TxRunner = async (fn) => {
    const snapshot = repo.row ? { ...repo.row } : null;
    const count = events.length;
    try {
      return await fn(tx);
    } catch (error) {
      repo.row = snapshot;
      events.length = count;
      throw error;
    }
  };
  return {
    service: new ReportingScheduleService({
      repo,
      audit: {
        record: async (_tx, event) => {
          if (auditFails) throw new Error("audit unavailable");
          events.push(event);
        },
      },
      runTx,
    }),
    repo,
    events,
    failAudit: () => { auditFails = true; },
  };
}

describe("ReportingScheduleService", () => {
  it("updates the singleton, attributes the admin, and audits the old and new values", async () => {
    const { service, repo, events } = build(config(2));
    const updated = await service.updateOffset(admin, { submissionDeadlineOffsetDays: 5 });
    expect(updated.submissionDeadlineOffsetDays).toBe(5);
    expect(repo.row).toMatchObject({ submissionDeadlineOffsetDays: 5, updatedByUserId: admin.userId });
    expect(events[0]).toMatchObject({
      action: "REPORTING_SCHEDULE_UPDATED",
      metadata: { fromOffsetDays: 2, toOffsetDays: 5 },
    });
  });

  it("does not audit or update attribution when the value is unchanged", async () => {
    const { service, repo, events } = build(config(2));
    await service.updateOffset(admin, { submissionDeadlineOffsetDays: 2 });
    expect(repo.row?.updatedByUserId).toBeNull();
    expect(events).toHaveLength(0);
  });

  it("rolls back the update when the audit insert fails", async () => {
    const { service, repo, events, failAudit } = build(config(2));
    failAudit();
    await expect(service.updateOffset(admin, { submissionDeadlineOffsetDays: 5 })).rejects.toThrow("audit unavailable");
    expect(repo.row?.submissionDeadlineOffsetDays).toBe(2);
    expect(events).toHaveLength(0);
  });

  it("requires an admin and reports a missing singleton", async () => {
    const { service } = build(config(2));
    await expect(service.get(student)).rejects.toMatchObject({ status: 403 });
    await expect(service.updateOffset(student, { submissionDeadlineOffsetDays: 3 })).rejects.toMatchObject({ status: 403 });
    const empty = build(null);
    await expect(empty.service.get(admin)).rejects.toThrow(/not configured/);
    await expect(empty.service.updateOffset(admin, { submissionDeadlineOffsetDays: 3 })).rejects.toThrow(/not configured/);
  });

  it("validates nonnegative offsets through the 365-day application limit", () => {
    for (const value of [0, 30, 365]) {
      expect(updateBodySchema.safeParse({ submissionDeadlineOffsetDays: value }).success).toBe(true);
    }
    for (const value of [-1, 1.5, 366, "2"]) {
      expect(updateBodySchema.safeParse({ submissionDeadlineOffsetDays: value }).success).toBe(false);
    }
    expect(updateBodySchema.safeParse({ submissionDeadlineOffsetDays: 2, extra: 1 }).success).toBe(false);
  });
});
