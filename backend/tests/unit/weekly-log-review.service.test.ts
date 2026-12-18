import { describe, expect, it } from "vitest";
import type { AttachmentStatus } from "@prisma/client";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { WeeklyLogRecord } from "../../src/modules/weekly-log/weekly-log.repository";
import type {
  AttachmentForReview,
  AwaitingReviewRecord,
  WeeklyLogReviewRepository,
} from "../../src/modules/weekly-log/weekly-log-review.repository";
import { WeeklyLogReviewService } from "../../src/modules/weekly-log/weekly-log-review.service";
import { awaitingReviewQuerySchema, reviewBodySchema } from "../../src/modules/weekly-log/weekly-log-review.validation";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const actorOf = (
  userId: string,
  roles: string[],
  profileIds: { student?: string; universitySupervisor?: string } = {},
): ActorContext =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set(roles),
    profileIds: { organizationSupervisor: [], ...profileIds },
  }) as unknown as ActorContext;

const uniSupervisor = actorOf("uni-user-1", ["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "uni-sup-1" });
const otherSupervisor = actorOf("uni-user-9", ["UNIVERSITY_SUPERVISOR"], { universitySupervisor: "uni-sup-9" });
const supervisorWithoutProfile = actorOf("uni-user-8", ["UNIVERSITY_SUPERVISOR"]);
const admin = actorOf("admin-1", ["ADMIN"]);
const student = actorOf("user-student-1", ["STUDENT"], { student: "student-profile-1" });
const orgSupervisor = actorOf("org-user-1", ["ORGANIZATION_SUPERVISOR"]);

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const NOW = new Date("2026-12-10T09:00:00.000Z");
const TEXT = "Built the intake form and wrote the validation tests.";
const COMMENT = "Please describe what you personally built.";

const attachmentOf = (over: Partial<AttachmentForReview> = {}): AttachmentForReview => ({
  id: "att-1",
  status: "ACTIVE",
  studentId: "student-profile-1",
  startDate: day("2026-12-01"),
  endDate: day("2027-02-28"),
  reportingPeriodLengthDays: 7,
  universitySupervisorId: "uni-sup-1",
  organization: { name: "Acme Ltd" },
  student: {
    registrationNumber: "CIT-221-029/2024",
    course: "Bachelor of Science in Information Technology",
    yearOfStudy: 3,
    user: { name: "Jane Student" },
  },
  ...over,
});

function logOf(over: Partial<WeeklyLogRecord> = {}): WeeklyLogRecord {
  const at = day("2026-12-09");
  return {
    id: "log-1",
    attachmentId: "att-1",
    periodNumber: 2,
    activities: TEXT,
    skillsLearned: null,
    challenges: null,
    reflection: null,
    status: "SUBMITTED",
    reviewedById: null,
    revisionComment: null,
    orgVerifiedAt: null,
    orgVerifiedBy: null,
    createdAt: at,
    updatedAt: at,
    versions: [{
      id: "v-1",
      weeklyLogId: "log-1",
      versionNumber: 1,
      activities: TEXT,
      skillsLearned: null,
      challenges: null,
      reflection: null,
      savedAt: at,
    }],
    ...over,
  } as WeeklyLogRecord;
}

const key = (attachmentId: string, periodNumber: number) => `${attachmentId}:${periodNumber}`;
const clone = (log: WeeklyLogRecord): WeeklyLogRecord => ({ ...log, versions: log.versions.map((v) => ({ ...v })) });

class FakeRepo implements WeeklyLogReviewRepository {
  attachments = new Map<string, AttachmentForReview>();
  logs = new Map<string, WeeklyLogRecord>();
  offsetDays: number | null = 2;
  raceFail = false;
  calls: string[] = [];

  async getDeadlineOffsetDays() {
    return this.offsetDays;
  }
  async findAttachmentForReview(_tx: Tx, id: string) {
    const row = this.attachments.get(id);
    return row ? { ...row } : null;
  }
  async lockAttachmentForReviewShare(_tx: Tx, id: string) {
    this.calls.push(`attachmentLock:${id}`);
    return this.findAttachmentForReview({} as Tx, id);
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
  async listAwaitingReview(_tx: Tx, profileId: string, query: { limit: number; cursor?: string }) {
    return [...this.logs.values()]
      .filter((log) => {
        const attachment = this.attachments.get(log.attachmentId);
        return log.status === "SUBMITTED"
          && attachment?.universitySupervisorId === profileId
          && ["ACTIVE", "COMPLETION_PENDING", "ENDED_EARLY"].includes(attachment.status);
      })
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, query.limit)
      .map((log) => {
        const attachment = this.attachments.get(log.attachmentId)!;
        return {
          ...clone(log),
          attachment: {
            id: attachment.id,
            startDate: attachment.startDate,
            endDate: attachment.endDate,
            reportingPeriodLengthDays: attachment.reportingPeriodLengthDays,
            organization: attachment.organization,
            student: attachment.student,
          },
        } as unknown as AwaitingReviewRecord;
      });
  }
  private move(id: string, patch: Partial<WeeklyLogRecord>) {
    if (this.raceFail) return false;
    const found = [...this.logs.entries()].find(([, log]) => log.id === id);
    if (!found || found[1].status !== "SUBMITTED") return false;
    this.logs.set(found[0], { ...found[1], ...patch });
    return true;
  }
  async markReviewed(_tx: Tx, input: { id: string; reviewerUserId: string }) {
    return this.move(input.id, { status: "REVIEWED", reviewedById: input.reviewerUserId, revisionComment: null });
  }
  async markNeedsRevision(_tx: Tx, input: { id: string; reviewerUserId: string; comment: string }) {
    return this.move(input.id, {
      status: "NEEDS_REVISION",
      reviewedById: input.reviewerUserId,
      revisionComment: input.comment,
    });
  }
}

function build(options: { attachments?: AttachmentForReview[]; logs?: WeeklyLogRecord[] } = {}) {
  const repo = new FakeRepo();
  for (const attachment of options.attachments ?? [attachmentOf()]) repo.attachments.set(attachment.id, attachment);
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
    service: new WeeklyLogReviewService({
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

describe("WeeklyLogReviewService.review", () => {
  it("approves a submitted log and audits the version", async () => {
    const { service, repo, events, notifications } = build({ logs: [logOf()] });
    const view = await service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" });
    expect(view).toMatchObject({ status: "REVIEWED", revisionComment: null, activities: TEXT });
    expect(repo.logs.get("att-1:2")).toMatchObject({ status: "REVIEWED", reviewedById: uniSupervisor.userId });
    expect(events[0]?.action).toBe("WEEKLY_LOG_REVIEWED");
    expect(events[0]?.metadata).toEqual({
      attachmentId: "att-1",
      periodNumber: 2,
      versionNumber: 1,
      fromStatus: "SUBMITTED",
      toStatus: "REVIEWED",
    });
    expect(notifications.events[0]).toMatchObject({
      key: "WEEKLY_LOG_REVIEWED",
      params: { recipientUserIds: ["student-user-att-1"], actorUserId: uniSupervisor.userId, entityId: "log-1" },
    });
  });

  it("requests revision with a comment and keeps it out of audit", async () => {
    const { service, repo, events, notifications } = build({ logs: [logOf()] });
    const view = await service.review(uniSupervisor, "att-1", 2, { decision: "NEEDS_REVISION", comment: COMMENT });
    expect(view).toMatchObject({ status: "NEEDS_REVISION", revisionComment: COMMENT });
    expect(repo.logs.get("att-1:2")).toMatchObject({ reviewedById: uniSupervisor.userId, revisionComment: COMMENT });
    expect(events[0]?.action).toBe("WEEKLY_LOG_REVISION_REQUESTED");
    expect(JSON.stringify(events[0]?.metadata)).not.toContain("personally");
    expect(notifications.events[0]).toMatchObject({
      key: "WEEKLY_LOG_REVISION_REQUESTED",
      params: { recipientUserIds: ["student-user-att-1"], actorUserId: uniSupervisor.userId, entityId: "log-1" },
    });
  });

  it("rolls back review when the notification write fails", async () => {
    const { service, repo, notifications } = build({ logs: [logOf()] });
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow(
      "notification unavailable",
    );
    expect(repo.logs.get("att-1:2")?.status).toBe("SUBMITTED");
  });

  it.each(["NEEDS_REVISION", "REVIEWED"] as const)("refuses to review a log that is %s", async (status) => {
    const { service, repo, notifications } = build({ logs: [logOf({ status, reviewedById: uniSupervisor.userId })] });
    await expect(service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow(/Cannot review a log/);
    expect(repo.logs.get("att-1:2")?.status).toBe(status);
    expect(notifications.events).toHaveLength(0);
  });

  it("rejects drafts and refuses closed or unassigned attachments", async () => {
    const draft = build({ logs: [logOf({ status: "DRAFT", versions: [] })] });
    await expect(draft.service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow(/not found/i);
    for (const status of ["CONFIRMED", "COMPLETED"] as AttachmentStatus[]) {
      const closed = build({ attachments: [attachmentOf({ status })], logs: [logOf()] });
      await expect(closed.service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow(/Cannot review logs/);
    }
  });

  it("allows active, completion-pending and ended-early attachments", async () => {
    for (const status of ["ACTIVE", "COMPLETION_PENDING", "ENDED_EARLY"] as AttachmentStatus[]) {
      const { service } = build({ attachments: [attachmentOf({ status })], logs: [logOf()] });
      await expect(service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" })).resolves.toMatchObject({ status: "REVIEWED" });
    }
  });

  it("lets only the assigned supervisor act", async () => {
    const { service, repo } = build({ logs: [logOf()] });
    await expect(service.review(otherSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow(/not found/i);
    await expect(service.review(admin, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow();
    await expect(service.review(student, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow();
    await expect(service.review(orgSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow();
    await expect(service.review(supervisorWithoutProfile, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow();
    expect(repo.logs.get("att-1:2")?.status).toBe("SUBMITTED");
  });

  it("reports conflicts and rolls audit failures back", async () => {
    const race = build({ logs: [logOf()] });
    race.repo.raceFail = true;
    await expect(race.service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow(/changed by someone else/);
    const failing = build({ logs: [logOf()] });
    failing.failAudit();
    await expect(failing.service.review(uniSupervisor, "att-1", 2, { decision: "REVIEWED" })).rejects.toThrow(/audit unavailable/);
    expect(failing.repo.logs.get("att-1:2")).toMatchObject({ status: "SUBMITTED", reviewedById: null });
  });
});

describe("WeeklyLogReviewService reads", () => {
  it("shows drafts as not written and excludes them from log detail", async () => {
    const { service } = build({
      logs: [
        logOf({ id: "log-p1", periodNumber: 1, status: "DRAFT", versions: [] }),
        logOf({ id: "log-p2", periodNumber: 2 }),
      ],
    });
    const overview = await service.periods(uniSupervisor, "att-1");
    expect(overview.periods[0]).toMatchObject({ state: "NOT_WRITTEN", missing: true, versionCount: 0 });
    await expect(service.getLog(uniSupervisor, "att-1", 1)).rejects.toThrow(/not found/i);
  });

  it("shows latest submitted content and student summary", async () => {
    const { service } = build({ logs: [logOf({ status: "NEEDS_REVISION", activities: "Edited but not resubmitted", revisionComment: COMMENT })] });
    const view = await service.getLog(uniSupervisor, "att-1", 2);
    expect(view.activities).toBe(TEXT);
    expect(view.student).toEqual({
      name: "Jane Student",
      registrationNumber: "CIT-221-029/2024",
      course: "Bachelor of Science in Information Technology",
      yearOfStudy: 3,
    });
    expect(view).not.toHaveProperty("reviewedById");
    expect(view).not.toHaveProperty("orgVerifiedBy");
  });

  it("lists only submitted logs on reviewable attachments, oldest first", async () => {
    const at = (iso: string) => new Date(iso);
    const { service } = build({
      attachments: [
        attachmentOf(),
        attachmentOf({ id: "att-2", universitySupervisorId: "uni-sup-9" }),
        attachmentOf({ id: "att-3", status: "COMPLETED" }),
        attachmentOf({ id: "att-4", status: "ENDED_EARLY" }),
      ],
      logs: [
        logOf({ id: "log-a1p2", attachmentId: "att-1", periodNumber: 2, updatedAt: at("2026-12-09T08:00:00.000Z") }),
        logOf({ id: "log-a1p1", attachmentId: "att-1", periodNumber: 1, updatedAt: at("2026-12-08T08:00:00.000Z") }),
        logOf({ id: "log-a1p3", attachmentId: "att-1", periodNumber: 3, status: "DRAFT", versions: [] }),
        logOf({ id: "log-a2", attachmentId: "att-2", periodNumber: 1 }),
        logOf({ id: "log-a3", attachmentId: "att-3", periodNumber: 1 }),
        logOf({ id: "log-a4", attachmentId: "att-4", periodNumber: 1, updatedAt: at("2026-12-10T08:00:00.000Z") }),
      ],
    });
    const items = await service.awaitingReview(uniSupervisor, { limit: 10 });
    expect(items.map((item) => `${item.attachmentId}:${item.periodNumber}`)).toEqual(["att-1:1", "att-1:2", "att-4:1"]);
    expect(items[0]?.logId).toBe("log-a1p1");
  });

  it("denies non-supervisors and supervisors without a profile", async () => {
    const { service } = build({ logs: [logOf()] });
    for (const actor of [admin, student, orgSupervisor, supervisorWithoutProfile]) {
      await expect(service.awaitingReview(actor, { limit: 10 })).rejects.toThrow();
      await expect(service.periods(actor, "att-1")).rejects.toThrow();
      await expect(service.getLog(actor, "att-1", 2)).rejects.toThrow();
    }
  });
});

describe("weekly log review validation", () => {
  it("validates decisions and revision comments", () => {
    expect(reviewBodySchema.safeParse({ decision: "REVIEWED" }).success).toBe(true);
    expect(reviewBodySchema.safeParse({ decision: "REVIEWED", comment: "fine" }).success).toBe(false);
    const revision = reviewBodySchema.parse({ decision: "NEEDS_REVISION", comment: `  ${COMMENT}  ` });
    expect(revision).toEqual({ decision: "NEEDS_REVISION", comment: COMMENT });
    expect(reviewBodySchema.safeParse({ decision: "NEEDS_REVISION", comment: "too short" }).success).toBe(false);
    expect(reviewBodySchema.safeParse({ decision: "NEEDS_REVISION", comment: "x".repeat(1001) }).success).toBe(false);
  });

  it("rejects unknown decisions and extra keys", () => {
    expect(reviewBodySchema.safeParse({ decision: "APPROVED" }).success).toBe(false);
    expect(reviewBodySchema.safeParse({ decision: "REVIEWED", status: "REVIEWED" }).success).toBe(false);
  });

  it("validates the awaiting-review query", () => {
    expect(awaitingReviewQuerySchema.parse({})).toMatchObject({ limit: 50 });
    expect(awaitingReviewQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(awaitingReviewQuerySchema.safeParse({ cursor: "not-a-uuid" }).success).toBe(false);
  });
});
