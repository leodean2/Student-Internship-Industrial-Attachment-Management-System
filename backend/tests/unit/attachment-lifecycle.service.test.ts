import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import { SYSTEM_USER_ID } from "../../src/shared/system-user";
import type {
  AttachmentLifecycleRepository,
  LifecycleCandidates,
  LifecycleRunStatus,
} from "../../src/modules/attachment-lifecycle/lifecycle.repository";
import { AttachmentLifecycleService } from "../../src/modules/attachment-lifecycle/lifecycle.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

type Status = "CONFIRMED" | "ACTIVE" | "COMPLETION_PENDING" | "COMPLETED" | "ENDED_EARLY";
interface FakeAttachment {
  status: Status;
  startDate: string;
  endDate: string;
  supervisorId: string | null;
  studentActive: boolean;
}

const TODAY = "2026-11-19";
const attachment = (over: Partial<FakeAttachment> = {}): FakeAttachment => ({
  status: "CONFIRMED",
  startDate: "2026-11-01",
  endDate: "2027-02-01",
  supervisorId: "uni-sup-1",
  studentActive: true,
  ...over,
});

class FakeRepo implements AttachmentLifecycleRepository {
  attachments = new Map<string, FakeAttachment>();
  jobRuns: { id: string; status: string; itemsProcessed: number; itemsFailed: number }[] = [];
  calls: string[] = [];
  failActivateFor = new Set<string>();
  raceSkipFor = new Set<string>();
  candidatesError: Error | null = null;

  async startJobRun() {
    this.calls.push("startJobRun");
    const id = `run-${this.jobRuns.length + 1}`;
    this.jobRuns.push({ id, status: "RUNNING", itemsProcessed: 0, itemsFailed: 0 });
    return id;
  }
  async finishJobRun(
    _tx: Tx,
    jobRunId: string,
    result: { itemsProcessed: number; itemsFailed: number; status: LifecycleRunStatus },
  ) {
    this.calls.push("finishJobRun");
    const run = this.jobRuns.find((candidate) => candidate.id === jobRunId)!;
    Object.assign(run, result);
  }
  async findCandidates(_tx: Tx, limit: number): Promise<LifecycleCandidates> {
    this.calls.push("findCandidates");
    if (this.candidatesError) throw this.candidatesError;
    const entries = [...this.attachments.entries()].sort(
      ([idA, a], [idB, b]) => a.startDate.localeCompare(b.startDate) || idA.localeCompare(idB),
    );
    const confirmedDue = entries.filter(([, a]) => a.status === "CONFIRMED" && a.startDate <= TODAY);
    const activatable = confirmedDue.filter(([, a]) => a.supervisorId !== null && a.studentActive).map(([id]) => id);
    const noSupervisor = confirmedDue.filter(([, a]) => a.supervisorId === null).map(([id]) => id);
    const inactive = confirmedDue.filter(([, a]) => a.supervisorId !== null && !a.studentActive).map(([id]) => id);
    const completionDue = entries.filter(([, a]) => a.status === "ACTIVE" && a.endDate < TODAY).map(([id]) => id);
    return {
      activatable: activatable.slice(0, limit),
      completionDue: completionDue.slice(0, limit),
      blockedNoSupervisor: { count: noSupervisor.length, sampleIds: noSupervisor.slice(0, limit) },
      blockedStudentInactive: { count: inactive.length, sampleIds: inactive.slice(0, limit) },
      truncated:
        activatable.length > limit ||
        completionDue.length > limit ||
        noSupervisor.length > limit ||
        inactive.length > limit,
    };
  }
  async lockAttachment(_tx: Tx, id: string) {
    this.calls.push(`lock:${id}`);
    return this.attachments.has(id);
  }
  async activate(_tx: Tx, id: string) {
    if (this.failActivateFor.has(id)) {
      throw new Prisma.PrismaClientKnownRequestError("one ACTIVE attachment per student", {
        code: "P2002",
        clientVersion: "test",
      });
    }
    if (this.raceSkipFor.has(id)) return false;
    const row = this.attachments.get(id);
    if (
      !row ||
      row.status !== "CONFIRMED" ||
      row.startDate > TODAY ||
      row.supervisorId === null ||
      !row.studentActive
    ) {
      return false;
    }
    row.status = "ACTIVE";
    return true;
  }
  async markCompletionPending(_tx: Tx, id: string) {
    const row = this.attachments.get(id);
    if (!row || row.status !== "ACTIVE" || !(row.endDate < TODAY)) return false;
    row.status = "COMPLETION_PENDING";
    return true;
  }
}

function build(
  initial: Record<string, FakeAttachment> = {},
  options: { batchSize?: number; failBlockedNotifications?: boolean } = {},
) {
  const repo = new FakeRepo();
  for (const [id, row] of Object.entries(initial)) repo.attachments.set(id, { ...row });
  const events: AuditEvent[] = [];
  const failAuditFor = new Set<string>();
  const logs: { level: string; obj: Record<string, unknown>; msg: string }[] = [];
  const logger = {
    info: (obj: object, msg: string) => logs.push({ level: "info", obj: obj as Record<string, unknown>, msg }),
    warn: (obj: object, msg: string) => logs.push({ level: "warn", obj: obj as Record<string, unknown>, msg }),
    error: (obj: object, msg: string) => logs.push({ level: "error", obj: obj as Record<string, unknown>, msg }),
  };
  const audit = {
    record: async (_tx: Tx, event: AuditEvent) => {
      if (failAuditFor.has(event.targetId)) throw new Error("audit unavailable");
      events.push(event);
    },
  };
  const runTx: TxRunner = async (fn) => {
    const attachments = new Map([...repo.attachments].map(([key, value]) => [key, { ...value }]));
    const count = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.attachments = attachments;
      events.length = count;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  const notifications = createTestNotificationEmitter();
  const notificationEmitter = options.failBlockedNotifications
    ? {
        ...notifications.emitter,
      emit: async (
        tx: Tx,
        key: Parameters<typeof notifications.emitter.emit>[1],
        params: Parameters<typeof notifications.emitter.emit>[2],
      ) => {
          if (key === "ATTACHMENT_BLOCKED_NO_SUPERVISOR" || key === "ATTACHMENT_BLOCKED_STUDENT_INACTIVE") {
            throw new Error("blocked notification unavailable");
          }
          return notifications.emitter.emit(tx, key, params);
        },
      }
    : notifications.emitter;
  const service = new AttachmentLifecycleService({
    repo,
    audit,
    runTx,
    logger,
    notifications: notificationEmitter,
    batchSize: options.batchSize,
  });
  return { service, repo, events, logs, notifications: notifications.events, failAuditFor };
}

describe("AttachmentLifecycleService.run: activation", () => {
  it("activates an eligible attachment and audits it as the SYSTEM user", async () => {
    const { service, repo, events, notifications } = build({ a1: attachment() });
    const result = await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("ACTIVE");
    expect(result).toMatchObject({ activated: 1, completionPending: 0, failed: 0, status: "SUCCESS" });
    expect(events).toEqual([
      expect.objectContaining({
        actorUserId: SYSTEM_USER_ID,
        action: "ATTACHMENT_ACTIVATED",
        targetType: "Attachment",
        targetId: "a1",
        metadata: { fromStatus: "CONFIRMED", toStatus: "ACTIVE" },
      }),
    ]);
    expect(notifications[0]).toMatchObject({
      key: "ATTACHMENT_ACTIVATED",
      params: {
        recipientUserIds: ["student-user-a1", "organization-user-a1", "university-user-a1"],
        actorUserId: SYSTEM_USER_ID,
        entityId: "a1",
      },
    });
  });

  it("uses the database date: start today activates, start tomorrow does not", async () => {
    const { service, repo } = build({
      today: attachment({ startDate: TODAY }),
      tomorrow: attachment({ startDate: "2026-11-20" }),
    });
    await service.run();
    expect(repo.attachments.get("today")?.status).toBe("ACTIVE");
    expect(repo.attachments.get("tomorrow")?.status).toBe("CONFIRMED");
  });

  it("leaves an attachment with no supervisor CONFIRMED, reports it, and does not count it as processed", async () => {
    const { service, repo, events, logs, notifications } = build({ a1: attachment({ supervisorId: null }) });
    const result = await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("CONFIRMED");
    expect(events).toHaveLength(0);
    expect(notifications).toContainEqual({
      key: "ATTACHMENT_BLOCKED_NO_SUPERVISOR",
      params: {
        recipientUserIds: ["admin-user-1", "admin-user-2"],
        actorUserId: SYSTEM_USER_ID,
        entityId: "a1",
        dedupeKey: "a1",
      },
    });
    expect(result).toMatchObject({ activated: 0, blockedNoSupervisor: 1, itemsProcessed: 0, status: "SUCCESS" });
    expect(logs.find((entry) => entry.level === "warn")?.obj).toMatchObject({ count: 1, sampleIds: ["a1"] });
  });

  it("leaves an attachment whose student is not ACTIVE CONFIRMED and reports it", async () => {
    const { service, repo, events, notifications } = build({ a1: attachment({ studentActive: false }) });
    const result = await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("CONFIRMED");
    expect(events).toHaveLength(0);
    expect(notifications).toContainEqual({
      key: "ATTACHMENT_BLOCKED_STUDENT_INACTIVE",
      params: {
        recipientUserIds: ["admin-user-1", "admin-user-2"],
        actorUserId: SYSTEM_USER_ID,
        entityId: "a1",
        dedupeKey: "a1",
      },
    });
    expect(result).toMatchObject({ blockedStudentInactive: 1, itemsProcessed: 0 });
  });

  it("limits blocked attachment notifications to the configured batch size", async () => {
    const { service, notifications } = build(
      {
        a1: attachment({ supervisorId: null }),
        a2: attachment({ supervisorId: null }),
        a3: attachment({ supervisorId: null }),
      },
      { batchSize: 2 },
    );
    const result = await service.run();
    expect(notifications).toHaveLength(2);
    expect(notifications.map(({ params }) => params.entityId)).toEqual(["a1", "a2"]);
    expect(result.truncated).toBe(true);
  });

  it("continues processing eligible attachments when blocked notifications fail", async () => {
    const { service, repo, logs } = build(
      {
        blocked: attachment({ supervisorId: null }),
        eligible: attachment(),
      },
      { failBlockedNotifications: true },
    );
    const result = await service.run();
    expect(repo.attachments.get("eligible")?.status).toBe("ACTIVE");
    expect(result).toMatchObject({ activated: 1, failed: 0, status: "SUCCESS" });
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: "warn",
        msg: "could not record blocked-attachment notifications; the job continues",
        obj: { error: "Error: blocked notification unavailable" },
      }),
    );
  });

  it("only touches CONFIRMED and ACTIVE attachments", async () => {
    const { service, repo, events } = build({
      pending: attachment({ status: "COMPLETION_PENDING", endDate: "2026-01-01" }),
      done: attachment({ status: "COMPLETED", endDate: "2026-01-01" }),
      ended: attachment({ status: "ENDED_EARLY", endDate: "2026-01-01" }),
    });
    const result = await service.run();
    expect(events).toHaveLength(0);
    expect(result.itemsProcessed).toBe(0);
    expect(repo.attachments.get("pending")?.status).toBe("COMPLETION_PENDING");
    expect(repo.attachments.get("done")?.status).toBe("COMPLETED");
    expect(repo.attachments.get("ended")?.status).toBe("ENDED_EARLY");
  });
});

describe("AttachmentLifecycleService.run: completion", () => {
  it("moves an ACTIVE attachment past its end date to COMPLETION_PENDING and audits it", async () => {
    const { service, repo, events, notifications } = build({
      a1: attachment({ status: "ACTIVE", endDate: "2026-11-18" }),
    });
    const result = await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("COMPLETION_PENDING");
    expect(result).toMatchObject({ completionPending: 1, activated: 0, status: "SUCCESS" });
    expect(events[0]).toMatchObject({
      actorUserId: SYSTEM_USER_ID,
      action: "ATTACHMENT_COMPLETION_PENDING",
      metadata: { fromStatus: "ACTIVE", toStatus: "COMPLETION_PENDING" },
    });
    expect(notifications[0]?.key).toBe("ATTACHMENT_COMPLETION_PENDING");
  });

  it("uses endDate < today: ending today stays ACTIVE, ending yesterday completes", async () => {
    const { service, repo } = build({
      today: attachment({ status: "ACTIVE", endDate: TODAY }),
      yesterday: attachment({ status: "ACTIVE", endDate: "2026-11-18" }),
    });
    await service.run();
    expect(repo.attachments.get("today")?.status).toBe("ACTIVE");
    expect(repo.attachments.get("yesterday")?.status).toBe("COMPLETION_PENDING");
  });

  it("makes one transition per attachment per run: a past-end CONFIRMED attachment is activated first, completed next run", async () => {
    const { service, repo, events } = build({ a1: attachment({ startDate: "2026-09-01", endDate: "2026-11-01" }) });
    await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("ACTIVE");
    expect(events.map((event) => event.action)).toEqual(["ATTACHMENT_ACTIVATED"]);
    await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("COMPLETION_PENDING");
    expect(events.map((event) => event.action)).toEqual(["ATTACHMENT_ACTIVATED", "ATTACHMENT_COMPLETION_PENDING"]);
  });
});

describe("AttachmentLifecycleService.run: safety", () => {
  it("is idempotent: a second run changes nothing and writes no events", async () => {
    const { service, events } = build({ a1: attachment(), a2: attachment({ status: "ACTIVE", endDate: "2026-11-18" }) });
    await service.run();
    const after = events.length;
    const second = await service.run();
    expect(events).toHaveLength(after);
    expect(second).toMatchObject({ activated: 0, completionPending: 0, itemsProcessed: 0, status: "SUCCESS" });
  });

  it("counts an attachment whose conditions changed before the lock as skipped, not failed", async () => {
    const { service, repo, events } = build({ a1: attachment() });
    repo.raceSkipFor.add("a1");
    const result = await service.run();
    expect(result).toMatchObject({ skipped: 1, failed: 0, activated: 0, itemsProcessed: 1, status: "SUCCESS" });
    expect(events).toHaveLength(0);
    expect(repo.attachments.get("a1")?.status).toBe("CONFIRMED");
  });

  it("isolates a unique violation to its attachment, rolls it back and keeps processing the others", async () => {
    const { service, repo, events, logs } = build({ a1: attachment(), a2: attachment({ startDate: "2026-11-02" }) });
    repo.failActivateFor.add("a1");
    const result = await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("CONFIRMED");
    expect(repo.attachments.get("a2")?.status).toBe("ACTIVE");
    expect(events.map((event) => event.targetId)).toEqual(["a2"]);
    expect(result).toMatchObject({ activated: 1, failed: 1, itemsProcessed: 2, itemsFailed: 1, status: "PARTIAL_FAILURE" });
    expect(logs.find((entry) => entry.obj["attachmentId"] === "a1")?.obj).toMatchObject({
      step: "ACTIVATE",
      reason: "unique-violation",
    });
  });

  it("records FAILED when every attempted attachment fails", async () => {
    const { service, repo } = build({ a1: attachment() });
    repo.failActivateFor.add("a1");
    const result = await service.run();
    expect(result).toMatchObject({ failed: 1, itemsProcessed: 1, itemsFailed: 1, status: "FAILED" });
    expect(repo.jobRuns[0]).toMatchObject({ status: "FAILED", itemsProcessed: 1, itemsFailed: 1 });
  });

  it("rolls back one attachment when its audit write fails and still processes the rest", async () => {
    const { service, repo, events, failAuditFor } = build({ a1: attachment(), a2: attachment({ startDate: "2026-11-02" }) });
    failAuditFor.add("a1");
    const result = await service.run();
    expect(repo.attachments.get("a1")?.status).toBe("CONFIRMED");
    expect(repo.attachments.get("a2")?.status).toBe("ACTIVE");
    expect(events.map((event) => event.targetId)).toEqual(["a2"]);
    expect(result).toMatchObject({ activated: 1, failed: 1, status: "PARTIAL_FAILURE" });
  });

  it("reports truncation when more attachments are due than one batch holds", async () => {
    const { service, repo } = build(
      {
        a1: attachment({ startDate: "2026-11-01" }),
        a2: attachment({ startDate: "2026-11-02" }),
        a3: attachment({ startDate: "2026-11-03" }),
      },
      { batchSize: 2 },
    );
    const first = await service.run();
    expect(first).toMatchObject({ activated: 2, truncated: true });
    expect(repo.attachments.get("a3")?.status).toBe("CONFIRMED");
    const second = await service.run();
    expect(second).toMatchObject({ activated: 1, truncated: false });
  });
});

describe("AttachmentLifecycleService job runs", () => {
  it("starts one job run before processing and finishes it once with the counts", async () => {
    const { service, repo } = build({ a1: attachment(), a2: attachment({ status: "ACTIVE", endDate: "2026-11-18" }) });
    await service.run();
    expect(repo.calls[0]).toBe("startJobRun");
    expect(repo.calls.filter((call) => call === "finishJobRun")).toHaveLength(1);
    expect(repo.jobRuns).toEqual([{ id: "run-1", status: "SUCCESS", itemsProcessed: 2, itemsFailed: 0 }]);
  });

  it("finishes the job run as FAILED and rethrows when candidate selection fails", async () => {
    const { service, repo } = build();
    repo.candidatesError = new Error("database unavailable");
    await expect(service.run()).rejects.toThrow(/database unavailable/);
    expect(repo.jobRuns).toEqual([{ id: "run-1", status: "FAILED", itemsProcessed: 0, itemsFailed: 0 }]);
  });
});

describe("AttachmentLifecycleService.preview", () => {
  it("reports what a run would do without writing anything, not even a job run", async () => {
    const { service, repo, events } = build({
      a1: attachment(),
      a2: attachment({ supervisorId: null }),
      a3: attachment({ status: "ACTIVE", endDate: "2026-11-18" }),
    });
    const preview = await service.preview();
    expect(preview).toMatchObject({
      wouldActivate: 1,
      wouldCompletionPending: 1,
      blockedNoSupervisor: { count: 1, sampleIds: ["a2"] },
      truncated: false,
    });
    expect(events).toHaveLength(0);
    expect(repo.jobRuns).toHaveLength(0);
    expect(repo.attachments.get("a1")?.status).toBe("CONFIRMED");
    expect(repo.attachments.get("a3")?.status).toBe("ACTIVE");
  });
});
