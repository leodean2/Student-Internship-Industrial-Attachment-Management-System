import { describe, expect, it } from "vitest";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { WeeklyLogRecord } from "../../src/modules/weekly-log/weekly-log.repository";
import type {
  AttachmentForOrg,
  WeeklyLogOrgRepository,
} from "../../src/modules/weekly-log/weekly-log-org.repository";
import { WeeklyLogOrgService } from "../../src/modules/weekly-log/weekly-log-org.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const actor = {
  userId: "u1",
  status: "ACTIVE",
  roles: new Set(["ORGANIZATION_SUPERVISOR"]),
  profileIds: {
    organizationSupervisor: [{ profileId: "p1", organizationId: "o1" }],
  },
} as unknown as ActorContext;

const attachment = (): AttachmentForOrg => ({
  id: "a1",
  status: "ACTIVE",
  studentId: "s1",
  startDate: new Date("2026-01-05T00:00:00.000Z"),
  endDate: new Date("2026-03-27T00:00:00.000Z"),
  reportingPeriodLengthDays: 7,
  organizationSupervisorId: "p1",
  student: { user: { name: "Test Student" } },
});

const log = (over: Partial<WeeklyLogRecord> = {}): WeeklyLogRecord =>
  ({
    id: "l1",
    attachmentId: "a1",
    periodNumber: 1,
    activities: "Work done",
    skillsLearned: null,
    challenges: null,
    reflection: null,
    status: "SUBMITTED",
    reviewedById: null,
    revisionComment: null,
    orgVerifiedAt: null,
    orgVerifiedBy: null,
    createdAt: new Date("2026-01-05T00:00:00.000Z"),
    updatedAt: new Date("2026-01-05T00:00:00.000Z"),
    versions: [{
      id: "v1",
      weeklyLogId: "l1",
      versionNumber: 1,
      activities: "Work done",
      skillsLearned: null,
      challenges: null,
      reflection: null,
      savedAt: new Date("2026-01-12T00:00:00.000Z"),
    }],
    ...over,
  }) as WeeklyLogRecord;

function build(over: { attachment?: Partial<AttachmentForOrg>; log?: Partial<WeeklyLogRecord> } = {}) {
  const repo = {
    findAttachmentForOrg: async (_tx: Tx, id: string) =>
      id === "a1" ? { ...attachment(), ...over.attachment } : null,
    lockAttachmentForOrgShare: async (_tx: Tx, id: string) =>
      id === "a1" ? { ...attachment(), ...over.attachment } : null,
    getDeadlineOffsetDays: async () => 2,
    lockLog: async () => log(over.log),
    findLog: async () => log(over.log),
    listLogs: async () => [log(over.log)],
    markVerified: async () => true,
  } satisfies WeeklyLogOrgRepository;
  const events: AuditEvent[] = [];
  const audit = {
    record: async (_tx: Tx, event: AuditEvent) => {
      events.push(event);
    },
  };
  const notifications = createTestNotificationEmitter();
  const runTx: TxRunner = async (fn) => {
    const count = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      events.length = count;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  return {
    service: new WeeklyLogOrgService({ repo, audit, runTx, notifications: notifications.emitter }),
    repo,
    events,
    notifications,
  };
}

describe("WeeklyLogOrgService.verify", () => {
  it("verifies and audits without log content", async () => {
    const { repo, service, events, notifications } = build();
    const view = await service.verify(actor, "a1", 1, 1);
    expect(view).toMatchObject({ status: "SUBMITTED", versionNumber: 1, studentName: "Test Student" });
    expect(events).toEqual([
      expect.objectContaining({
        action: "WEEKLY_LOG_ORG_VERIFIED",
        metadata: { attachmentId: "a1", periodNumber: 1, versionNumber: 1 },
      }),
    ]);
    expect(notifications.events[0]).toMatchObject({
      key: "WEEKLY_LOG_ORG_VERIFIED",
      params: { recipientUserIds: ["student-user-a1"], actorUserId: actor.userId, entityId: "l1" },
    });
  });

  it("refuses a draft", async () => {
    await expect(build({ log: { status: "DRAFT", versions: [] } }).service.verify(actor, "a1", 1, 1))
      .rejects.toThrow();
  });

  it("refuses a log needing revision", async () => {
    await expect(build({ log: { status: "NEEDS_REVISION" } }).service.verify(actor, "a1", 1, 1))
      .rejects.toThrow();
  });

  it("refuses an already verified log", async () => {
    await expect(build({
      log: { orgVerifiedAt: new Date("2026-01-13T00:00:00.000Z"), orgVerifiedBy: "u1" },
    }).service.verify(actor, "a1", 1, 1)).rejects.toThrow(/already verified/i);
  });

  it("refuses a stale version", async () => {
    await expect(build().service.verify(actor, "a1", 1, 2)).rejects.toThrow(/newer version/i);
  });

  it("refuses another supervisor's attachment", async () => {
    await expect(build({ attachment: { organizationSupervisorId: "p2" } }).service.verify(actor, "a1", 1, 1))
      .rejects.toThrow(/not found/i);
  });

  it("refuses a completed attachment", async () => {
    const { service, notifications } = build({ attachment: { status: "COMPLETED" } });
    await expect(service.verify(actor, "a1", 1, 1)).rejects.toThrow();
    expect(notifications.events).toHaveLength(0);
  });

  it("rolls back the audit when the notification write fails", async () => {
    const { service, events, notifications } = build();
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.verify(actor, "a1", 1, 1)).rejects.toThrow("notification unavailable");
    expect(events).toHaveLength(0);
    expect(notifications.events).toHaveLength(0);
  });
});
