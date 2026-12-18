import { describe, expect, it, vi } from "vitest";
import { FinalEvaluationAdminService } from "../../src/modules/final-evaluation/final-evaluation-admin.service";
import { FinalEvaluationStudentService } from "../../src/modules/final-evaluation/final-evaluation-student.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const actorWith = (role: string, profileIds: object = {}) =>
  ({ userId: "u1", status: "ACTIVE", roles: new Set([role]), profileIds: { organizationSupervisor: [], ...profileIds } }) as any;
const admin = actorWith("ADMIN");
const student = actorWith("STUDENT", { student: "s1" });
const runTx = ((fn: any) => fn({})) as any;

const record = {
  id: "f1",
  attachmentId: "a1",
  status: "FINALIZED",
  outcome: "SATISFACTORY",
  overallScore: { toFixed: () => "76.00" },
  finalizedAt: new Date("2026-12-01"),
  supersededAt: null,
  attachment: {
    organization: { name: "Org" },
    student: { registrationNumber: "R1", course: "IT", yearOfStudy: 3, user: { name: "Student" } },
  },
  ratings: [
    { criterionId: "c1", rating: 80, comment: "Good", criterion: { code: "C1", name: "One", weight: { toFixed: () => "100.00" } } },
  ],
  industryEvaluationVersionUsed: { versionNumber: 2, snapshot: [{ code: "I1", rating: 90 }] },
};

function setupAdmin(options: { attachment?: object | null; current?: object | null; newId?: string | null } = {}) {
  const repo = {
    lockAttachment: vi.fn().mockResolvedValue(
      options.attachment === null ? null : { id: "a1", status: "COMPLETED", ...options.attachment },
    ),
    lockCurrent: vi.fn().mockResolvedValue(
      options.current === null ? null : { id: "f1", status: "FINALIZED", ...options.current },
    ),
    supersede: vi.fn().mockResolvedValue(true),
    insertReopenedDraft: vi.fn().mockResolvedValue(options.newId === undefined ? "f2" : options.newId),
    linkSuperseded: vi.fn(),
    clearAttachmentOutcome: vi.fn().mockResolvedValue(true),
    listFinalized: vi.fn(),
    listForAttachment: vi.fn(),
  };
  const audit = { record: vi.fn() };
  const notifications = createTestNotificationEmitter();
  return {
    repo,
    audit,
    notifications,
    service: new FinalEvaluationAdminService({
      repo: repo as any,
      audit,
      runTx,
      notifications: notifications.emitter,
    }),
  };
}

describe("FinalEvaluationStudentService", () => {
  it("returns the finalized evaluation with ratings and the industry snapshot", async () => {
    const repo = { findFinalizedForStudent: vi.fn().mockResolvedValue(record) };
    const view = await new FinalEvaluationStudentService({ repo, runTx }).get(student, "a1");
    expect(repo.findFinalizedForStudent).toHaveBeenCalledWith({}, "s1", "a1");
    expect(view).toMatchObject({ overallScore: "76.00", outcome: "SATISFACTORY" });
    expect(view.ratings).toHaveLength(1);
    expect(view.industryEvaluation?.versionNumber).toBe(2);
  });

  it("returns not found when nothing is finalized", async () => {
    const repo = { findFinalizedForStudent: vi.fn().mockResolvedValue(null) };
    await expect(new FinalEvaluationStudentService({ repo, runTx }).get(student, "a1")).rejects.toThrow(/not found/i);
  });

  it("refuses a user who is not a student", async () => {
    const repo = { findFinalizedForStudent: vi.fn() };
    await expect(new FinalEvaluationStudentService({ repo, runTx }).get(admin, "a1")).rejects.toThrow();
    expect(repo.findFinalizedForStudent).not.toHaveBeenCalled();
  });
});

describe("FinalEvaluationAdminService.reopen", () => {
  const reason = { reason: "Grading error found on review." };

  it("refuses a non-admin", async () => {
    const { repo, service } = setupAdmin();
    await expect(service.reopen(student, "a1", reason)).rejects.toThrow();
    expect(repo.lockAttachment).not.toHaveBeenCalled();
  });

  it("supersedes, creates a draft, links them, reopens a COMPLETED attachment and audits", async () => {
    const { repo, audit, service, notifications } = setupAdmin();
    const result = await service.reopen(admin, "a1", reason);
    expect(result).toMatchObject({ status: "COMPLETION_PENDING", supersededId: "f1", newEvaluationId: "f2" });
    expect(repo.linkSuperseded).toHaveBeenCalledWith({}, { oldId: "f1", newId: "f2" });
    expect(repo.clearAttachmentOutcome).toHaveBeenCalledWith(
      {},
      { id: "a1", fromStatus: "COMPLETED", toStatus: "COMPLETION_PENDING" },
    );
    expect(audit.record.mock.calls[0]![1].action).toBe("FINAL_EVALUATION_REOPENED");
    expect(notifications.events[0]).toMatchObject({
      key: "FINAL_EVALUATION_REOPENED",
      params: {
        recipientUserIds: ["student-user-a1", "university-user-a1"],
        actorUserId: admin.userId,
        entityId: "f2",
      },
    });
  });

  it("rejects reopening when its notification write fails", async () => {
    const { service, notifications } = setupAdmin();
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.reopen(admin, "a1", reason)).rejects.toThrow("notification unavailable");
  });

  it("keeps an ENDED_EARLY attachment ENDED_EARLY", async () => {
    const { repo, service } = setupAdmin({ attachment: { status: "ENDED_EARLY" } });
    await service.reopen(admin, "a1", reason);
    expect(repo.clearAttachmentOutcome).toHaveBeenCalledWith(
      {},
      { id: "a1", fromStatus: "ENDED_EARLY", toStatus: "ENDED_EARLY" },
    );
  });

  it("refuses when the current evaluation is only a draft", async () => {
    const { repo, service, notifications } = setupAdmin({ current: { status: "DRAFT" } });
    await expect(service.reopen(admin, "a1", reason)).rejects.toThrow(/finalized/i);
    expect(repo.supersede).not.toHaveBeenCalled();
    expect(notifications.events).toHaveLength(0);
  });

  it("refuses while the attachment is not completed or ended early", async () => {
    const { repo, service } = setupAdmin({ attachment: { status: "ACTIVE" } });
    await expect(service.reopen(admin, "a1", reason)).rejects.toThrow();
    expect(repo.supersede).not.toHaveBeenCalled();
  });

  it("fails without linking when no University Supervisor is assigned", async () => {
    const { repo, audit, service } = setupAdmin({ newId: null });
    await expect(service.reopen(admin, "a1", reason)).rejects.toThrow(/assigned/i);
    expect(repo.linkSuperseded).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});
