import { describe, expect, it } from "vitest";
import { Prisma, type WeeklyLogStatus } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type {
  AttachmentForLogs,
  LogContent,
  WeeklyLogRecord,
  WeeklyLogRepository,
} from "../../src/modules/weekly-log/weekly-log.repository";
import { WeeklyLogService } from "../../src/modules/weekly-log/weekly-log.service";
import { logContentBodySchema, periodNumberParam } from "../../src/modules/weekly-log/weekly-log.validation";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const actorOf = (userId: string, roles: string[], student?: string): ActorContext =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { ...(student ? { student } : {}), organizationSupervisor: [] },
  }) as unknown as ActorContext;

const student = actorOf("user-student-1", ["STUDENT"], "student-profile-1");
const otherStudent = actorOf("user-student-2", ["STUDENT"], "student-profile-2");
const studentWithoutProfile = actorOf("user-student-3", ["STUDENT"]);
const admin = actorOf("admin-1", ["ADMIN"]);
const NOW = new Date("2026-12-10T09:00:00.000Z");
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const CONTENT: LogContent = {
  activities: "Built the intake form and wrote the validation tests.",
  skillsLearned: "TypeScript",
  challenges: null,
  reflection: null,
};

const attachmentOf = (over: Partial<AttachmentForLogs> = {}): AttachmentForLogs => ({
  id: "att-1",
  status: "ACTIVE",
  studentId: "student-profile-1",
  startDate: day("2026-12-01"),
  endDate: day("2027-02-28"),
  reportingPeriodLengthDays: 7,
  ...over,
});

const versionOf = (n: number, savedAt: string) => ({
  id: `v-${n}`,
  weeklyLogId: "log-1",
  versionNumber: n,
  activities: CONTENT.activities,
  skillsLearned: null,
  challenges: null,
  reflection: null,
  savedAt: new Date(savedAt),
});

function logOf(over: Partial<WeeklyLogRecord> = {}): WeeklyLogRecord {
  return {
    id: "log-1",
    attachmentId: "att-1",
    periodNumber: 2,
    activities: CONTENT.activities,
    skillsLearned: null,
    challenges: null,
    reflection: null,
    status: "DRAFT",
    reviewedById: null,
    revisionComment: null,
    orgVerifiedAt: null,
    orgVerifiedBy: null,
    createdAt: day("2026-12-08"),
    updatedAt: day("2026-12-08"),
    versions: [],
    ...over,
  } as WeeklyLogRecord;
}

const key = (attachmentId: string, periodNumber: number) => `${attachmentId}:${periodNumber}`;
const clone = (log: WeeklyLogRecord): WeeklyLogRecord => ({ ...log, versions: log.versions.map((v) => ({ ...v })) });

class FakeRepo implements WeeklyLogRepository {
  attachments = new Map<string, AttachmentForLogs>();
  logs = new Map<string, WeeklyLogRecord>();
  offsetDays: number | null = 2;
  ensureError: Error | null = null;
  updateCount = 0;
  calls: string[] = [];
  private next = 1;

  async findAttachment(_tx: Tx, id: string) {
    const row = this.attachments.get(id);
    return row ? { ...row } : null;
  }
  async lockAttachmentForShare(_tx: Tx, id: string) {
    this.calls.push(`attachmentLock:${id}`);
    return this.findAttachment({} as Tx, id);
  }
  async getDeadlineOffsetDays() {
    return this.offsetDays;
  }
  async ensureDraft(_tx: Tx, input: { attachmentId: string; periodNumber: number; content: LogContent }) {
    if (this.ensureError) throw this.ensureError;
    this.calls.push("ensureDraft");
    const k = key(input.attachmentId, input.periodNumber);
    if (this.logs.has(k)) return false;
    this.logs.set(k, logOf({
      id: `log-new-${this.next++}`,
      attachmentId: input.attachmentId,
      periodNumber: input.periodNumber,
      ...input.content,
    }));
    return true;
  }
  async lockLog(_tx: Tx, attachmentId: string, periodNumber: number) {
    this.calls.push("lockLog");
    const row = this.logs.get(key(attachmentId, periodNumber));
    return row ? clone(row) : null;
  }
  async findLog(_tx: Tx, attachmentId: string, periodNumber: number) {
    const row = this.logs.get(key(attachmentId, periodNumber));
    return row ? clone(row) : null;
  }
  async listLogs(_tx: Tx, attachmentId: string) {
    return [...this.logs.values()].filter((log) => log.attachmentId === attachmentId).map(clone);
  }
  private byId(id: string) {
    return [...this.logs.entries()].find(([, row]) => row.id === id);
  }
  async updateContent(_tx: Tx, input: { id: string; content: LogContent }) {
    const found = this.byId(input.id);
    if (!found || !(["DRAFT", "NEEDS_REVISION"] as WeeklyLogStatus[]).includes(found[1].status)) return false;
    this.updateCount += 1;
    this.logs.set(found[0], { ...found[1], ...input.content });
    return true;
  }
  async insertVersion(_tx: Tx, logId: string) {
    const found = this.byId(logId)!;
    const number = (found[1].versions[found[1].versions.length - 1]?.versionNumber ?? 0) + 1;
    this.calls.push(`version:${number}`);
    this.logs.set(found[0], {
      ...found[1],
      versions: [
        ...found[1].versions,
        { ...versionOf(number, NOW.toISOString()), weeklyLogId: logId, activities: found[1].activities },
      ],
    });
    return number;
  }
  async markSubmitted(_tx: Tx, input: { id: string; fromStatus: WeeklyLogStatus }) {
    const found = this.byId(input.id);
    if (!found || found[1].status !== input.fromStatus) return false;
    this.logs.set(found[0], {
      ...found[1],
      status: "SUBMITTED",
      reviewedById: null,
      orgVerifiedAt: null,
      orgVerifiedBy: null,
    });
    return true;
  }
}

function build(options: { attachment?: Partial<AttachmentForLogs>; logs?: WeeklyLogRecord[] } = {}) {
  const repo = new FakeRepo();
  repo.attachments.set("att-1", attachmentOf(options.attachment));
  for (const log of options.logs ?? []) repo.logs.set(key(log.attachmentId, log.periodNumber), log);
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
    const snapshot = new Map([...repo.logs].map(([k, v]) => [k, clone(v)]));
    const count = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.logs = snapshot;
      events.length = count;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  return {
    service: new WeeklyLogService({
      repo,
      audit,
      runTx,
      now: async () => NOW,
      notifications: notifications.emitter,
    }),
    repo,
    events,
    notifications,
    failAudit: () => (auditFails = true),
  };
}

describe("WeeklyLogService.saveDraft", () => {
  it("creates a draft for an open period and audits it without content", async () => {
    const { service, repo, events } = build();
    const view = await service.saveDraft(student, "att-1", 2, CONTENT);
    expect(view).toMatchObject({ periodNumber: 2, status: "DRAFT", activities: CONTENT.activities, versionCount: 0 });
    expect(events).toEqual([
      expect.objectContaining({
        action: "WEEKLY_LOG_CREATED",
        actorUserId: student.userId,
        targetId: repo.logs.get("att-1:2")!.id,
        metadata: { attachmentId: "att-1", periodNumber: 2 },
      }),
    ]);
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("intake");
  });

  it("allows an empty draft and edits an existing draft", async () => {
    const { service, repo } = build();
    await expect(service.saveDraft(student, "att-1", 2, { activities: "", skillsLearned: null, challenges: null, reflection: null }))
      .resolves.toMatchObject({ status: "DRAFT", activities: "" });
    await service.saveDraft(student, "att-1", 2, { ...CONTENT, activities: "Rewritten activities" });
    expect(repo.updateCount).toBe(1);
  });

  it("edits NEEDS_REVISION and refuses SUBMITTED and REVIEWED", async () => {
    const revision = build({ logs: [logOf({ status: "NEEDS_REVISION", revisionComment: "Add detail" })] });
    await expect(revision.service.saveDraft(student, "att-1", 2, { ...CONTENT, activities: "More detail" }))
      .resolves.toMatchObject({ status: "NEEDS_REVISION", revisionComment: "Add detail" });
    for (const status of ["SUBMITTED", "REVIEWED"] as const) {
      const closed = build({ logs: [logOf({ status })] });
      await expect(closed.service.saveDraft(student, "att-1", 2, CONTENT)).rejects.toThrow(/Cannot edit/);
    }
  });

  it("does not swallow a unique violation", async () => {
    const { service, repo } = build();
    repo.ensureError = new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
    await expect(service.saveDraft(student, "att-1", 2, CONTENT)).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  });

  it("rejects unopened or nonexistent periods and closed attachment statuses", async () => {
    const unopened = build();
    await expect(unopened.service.saveDraft(student, "att-1", 3, CONTENT)).rejects.toThrow(/not started/);
    await expect(unopened.service.saveDraft(student, "att-1", 14, CONTENT)).rejects.toThrow(/not found/i);
    const closed = build({ attachment: { status: "ENDED_EARLY" } });
    await expect(closed.service.saveDraft(student, "att-1", 2, CONTENT)).rejects.toThrow(/ACTIVE or COMPLETION_PENDING/);
  });

  it("allows COMPLETION_PENDING and hides other students", async () => {
    const pending = build({ attachment: { status: "COMPLETION_PENDING" } });
    await expect(pending.service.saveDraft(student, "att-1", 2, CONTENT)).resolves.toMatchObject({ status: "DRAFT" });
    await expect(pending.service.saveDraft(otherStudent, "att-1", 2, CONTENT)).rejects.toThrow(/not found/i);
    await expect(pending.service.saveDraft(admin, "att-1", 2, CONTENT)).rejects.toThrow();
  });

  it("rolls a draft back when audit fails", async () => {
    const { service, repo, events, failAudit } = build();
    failAudit();
    await expect(service.saveDraft(student, "att-1", 2, CONTENT)).rejects.toThrow(/audit unavailable/);
    expect(repo.logs.size).toBe(0);
    expect(events).toHaveLength(0);
  });
});

describe("WeeklyLogService.submit", () => {
  it("submits a draft as version 1 and audits without content", async () => {
    const { service, repo, events, notifications } = build({ logs: [logOf()] });
    const view = await service.submit(student, "att-1", 2);
    expect(view).toMatchObject({ status: "SUBMITTED", versionCount: 1, late: false });
    expect(repo.logs.get("att-1:2")?.versions).toHaveLength(1);
    expect(events[0]?.metadata).toEqual({
      attachmentId: "att-1",
      periodNumber: 2,
      versionNumber: 1,
      fromStatus: "DRAFT",
      toStatus: "SUBMITTED",
    });
    expect(notifications.events[0]).toMatchObject({
      key: "WEEKLY_LOG_SUBMITTED",
      params: {
        recipientUserIds: ["university-user-att-1"],
        actorUserId: student.userId,
        entityId: "log-1",
      },
    });
  });

  it("resubmits NEEDS_REVISION as version 2 and clears review and verification", async () => {
    const { service, repo, notifications } = build({
      logs: [logOf({
        status: "NEEDS_REVISION",
        reviewedById: "uni-user-1",
        revisionComment: "Please add detail",
        orgVerifiedAt: NOW,
        orgVerifiedBy: "org-user-1",
        versions: [versionOf(1, "2026-12-08T08:00:00.000Z")],
      })],
    });
    const view = await service.submit(student, "att-1", 2);
    expect(view).toMatchObject({
      status: "SUBMITTED",
      versionCount: 2,
      revisionComment: "Please add detail",
      orgVerifiedAt: null,
    });
    expect(repo.logs.get("att-1:2")).toMatchObject({ reviewedById: null, orgVerifiedBy: null });
    expect(notifications.events).toHaveLength(1);
    expect(notifications.events[0]?.key).toBe("WEEKLY_LOG_SUBMITTED");
  });

  it("requires 20 characters and rejects submitting twice", async () => {
    const short = build({ logs: [logOf({ activities: "too short" })] });
    await expect(short.service.submit(student, "att-1", 2)).rejects.toThrow();
    const submitted = build({ logs: [logOf({ status: "SUBMITTED" })] });
    await expect(submitted.service.submit(student, "att-1", 2)).rejects.toThrow(/Cannot submit/);
    expect(short.notifications.events).toHaveLength(0);
    expect(submitted.notifications.events).toHaveLength(0);
  });

  it("flags late submissions but accepts them", async () => {
    const late = build({ logs: [logOf({ periodNumber: 1 })] });
    await expect(late.service.submit(student, "att-1", 1)).resolves.toMatchObject({ status: "SUBMITTED", late: true });
  });

  it("rolls version and status back when audit fails", async () => {
    const { service, repo, failAudit } = build({ logs: [logOf()] });
    failAudit();
    await expect(service.submit(student, "att-1", 2)).rejects.toThrow(/audit unavailable/);
    expect(repo.logs.get("att-1:2")?.versions).toHaveLength(0);
    expect(repo.logs.get("att-1:2")?.status).toBe("DRAFT");
  });

  it("still submits without a supervisor and emits no recipient", async () => {
    const { service, notifications } = build({ logs: [logOf()] });
    notifications.emitter.attachmentParties = async () => ({
      studentUserId: student.userId,
      organizationSupervisorUserId: "org-user",
      universitySupervisorUserId: null,
    });
    await service.submit(student, "att-1", 2);
    expect(notifications.events[0]?.params.recipientUserIds).toEqual([]);
  });

  it("rolls back submission when its notification write fails", async () => {
    const { service, repo, notifications } = build({ logs: [logOf()] });
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.submit(student, "att-1", 2)).rejects.toThrow("notification unavailable");
    expect(repo.logs.get("att-1:2")?.status).toBe("DRAFT");
    expect(repo.logs.get("att-1:2")?.versions).toHaveLength(0);
  });
});

describe("WeeklyLogService reads", () => {
  it("lists periods with derived state, missing and verification", async () => {
    const { service } = build({
      logs: [
        logOf({ id: "log-p1", periodNumber: 1, status: "SUBMITTED", versions: [versionOf(1, "2026-12-08T10:00:00.000Z")] }),
        logOf({ id: "log-p2", periodNumber: 2, status: "DRAFT" }),
      ],
    });
    const overview = await service.periods(student, "att-1");
    expect(overview.periods).toHaveLength(13);
    expect(overview.periods[0]).toMatchObject({ state: "SUBMITTED", missing: false, late: false, versionCount: 1 });
    expect(overview.periods[1]).toMatchObject({ state: "DRAFT", missing: false });
  });

  it("derives missing drafts after the deadline", async () => {
    const draft = build({ logs: [logOf({ periodNumber: 1, status: "DRAFT" })] });
    const overview = await draft.service.periods(student, "att-1");
    expect(overview.periods[0]).toMatchObject({ state: "DRAFT", missing: true });
  });

  it("returns detail versions without reviewer or verifier ids", async () => {
    const { service } = build({
      logs: [logOf({
        status: "SUBMITTED",
        reviewedById: "uni-user-1",
        orgVerifiedBy: "org-user-1",
        orgVerifiedAt: NOW,
        versions: [versionOf(1, "2026-12-08T10:00:00.000Z")],
      })],
    });
    const view = await service.getLog(student, "att-1", 2);
    expect(view.versions).toEqual([expect.objectContaining({ versionNumber: 1 })]);
    expect(view).not.toHaveProperty("reviewedById");
    expect(view).not.toHaveProperty("orgVerifiedBy");
  });

  it("returns 404 for ownership, range and missing logs", async () => {
    const { service } = build({ logs: [logOf()] });
    await expect(service.getLog(otherStudent, "att-1", 2)).rejects.toThrow(/not found/i);
    await expect(service.getLog(student, "att-1", 99)).rejects.toThrow(/not found/i);
    await expect(service.getLog(student, "att-1", 5)).rejects.toThrow(/not found/i);
  });

  it("fails loudly when the deadline offset is missing", async () => {
    const { service, repo } = build();
    repo.offsetDays = null;
    await expect(service.periods(student, "att-1")).rejects.toThrow(/not configured/);
  });
});

describe("weekly log validation", () => {
  it("trims and nulls optional fields", () => {
    expect(logContentBodySchema.parse({
      activities: "  Worked on the form  ",
      skillsLearned: "  ",
      reflection: " Good week ",
    })).toEqual({
      activities: "Worked on the form",
      skillsLearned: null,
      challenges: null,
      reflection: "Good week",
    });
  });

  it("enforces length limits and strict keys", () => {
    expect(logContentBodySchema.safeParse({ activities: "a".repeat(4001) }).success).toBe(false);
    for (const field of ["skillsLearned", "challenges", "reflection"]) {
      expect(logContentBodySchema.safeParse({ activities: "x", [field]: "b".repeat(2000) }).success).toBe(true);
      expect(logContentBodySchema.safeParse({ activities: "x", [field]: "b".repeat(2001) }).success).toBe(false);
    }
    expect(logContentBodySchema.safeParse({ activities: "x", status: "REVIEWED" }).success).toBe(false);
  });

  it("parses period numbers", () => {
    expect(periodNumberParam.parse("7")).toBe(7);
    for (const bad of ["0", "-1", "1.5", "abc", "501"]) expect(periodNumberParam.safeParse(bad).success).toBe(false);
  });
});
