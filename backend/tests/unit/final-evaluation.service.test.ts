import { describe, expect, it, vi } from "vitest";
import {
  FinalEvaluationService,
  computeOverallScore,
} from "../../src/modules/final-evaluation/final-evaluation.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const supervisor = {
  userId: "u1",
  status: "ACTIVE",
  roles: new Set(["UNIVERSITY_SUPERVISOR"]),
  profileIds: { universitySupervisor: "p1", organizationSupervisor: [] },
} as any;

const criterion = (id: string, weight: string) => ({
  id,
  code: id.toUpperCase(),
  name: id,
  weight: { toFixed: () => weight },
});
const c1 = criterion("c1", "60.00");
const c2 = criterion("c2", "40.00");
const rated = (criterionRow: any, rating: number) => ({
  criterionId: criterionRow.id,
  rating,
  comment: null,
  criterion: criterionRow,
});

function setup(options: {
  attachment?: object;
  current?: object | null;
  industryVersionId?: string | null;
  auditFails?: boolean;
} = {}) {
  const attachment = {
    id: "a1",
    status: "COMPLETION_PENDING",
    universitySupervisorId: "p1",
    studentUserId: "student-user",
    ...options.attachment,
  };
  const current =
    options.current === null
      ? null
      : {
          id: "f1",
          attachmentId: "a1",
          status: "DRAFT",
          outcome: null,
          overallScore: null,
          finalizedAt: null,
          industryEvaluationVersionUsed: null,
          ratings: [rated(c1, 80), rated(c2, 70)],
          ...options.current,
        };
  const repo = {
    lockAttachment: vi.fn().mockResolvedValue(attachment),
    lockAttachmentForShare: vi.fn().mockResolvedValue(attachment),
    findAttachment: vi.fn().mockResolvedValue(attachment),
    createDraftIfMissing: vi.fn().mockResolvedValue(false),
    lockCurrent: vi.fn().mockResolvedValue(current),
    findCurrent: vi.fn().mockResolvedValue(current),
    updateDraft: vi.fn().mockResolvedValue(true),
    replaceRatings: vi.fn(),
    freezeIndustryEvaluation: vi.fn().mockResolvedValue(options.industryVersionId === undefined ? "v1" : options.industryVersionId),
    markFinalized: vi.fn().mockResolvedValue(true),
    completeAttachment: vi.fn().mockResolvedValue(true),
  };
  const criteria = { lockType: vi.fn(), findActiveByType: vi.fn().mockResolvedValue([c1, c2]) };
  const audit = {
    record: vi.fn().mockImplementation(async () => {
      if (options.auditFails) throw new Error("audit unavailable");
    }),
  };
  const notifications = createTestNotificationEmitter();
  const service = new FinalEvaluationService({
    repo: repo as any,
    criteria: criteria as any,
    audit,
    runTx: ((fn: any) => fn({})) as any,
    notifications: notifications.emitter,
  });
  return { repo, audit, criteria, service, notifications };
}

describe("computeOverallScore", () => {
  it.each([
    [[{ rating: 80, weight: "60.00" }, { rating: 70, weight: "40.00" }], "76.00"],
    [[{ rating: 100, weight: "30.00" }, { rating: 100, weight: "70.00" }], "100.00"],
    [[{ rating: 1, weight: "0.50" }, { rating: 0, weight: "99.50" }], "0.01"],
  ])("computes %j as %s", (entries, expected) => {
    expect(computeOverallScore(entries)).toBe(expected);
  });
});

describe("FinalEvaluationService", () => {
  it("returns not found when the attachment is not assigned to the supervisor", async () => {
    const { repo, service } = setup({ attachment: { universitySupervisorId: "other" } });
    await expect(service.saveDraft(supervisor, "a1", { ratings: [] })).rejects.toThrow(/not found/i);
    expect(repo.updateDraft).not.toHaveBeenCalled();
  });

  it("returns not found when the supervisor is the student", async () => {
    const { service } = setup({ attachment: { studentUserId: "u1" } });
    await expect(service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" })).rejects.toThrow(/not found/i);
  });

  it("rejects a draft rating for a criterion that is not active", async () => {
    const { repo, service } = setup();
    await expect(
      service.saveDraft(supervisor, "a1", { ratings: [{ criterionId: "gone", rating: 50 }] }),
    ).rejects.toThrow();
    expect(repo.replaceRatings).not.toHaveBeenCalled();
  });

  it("refuses to finalize a draft missing a criterion", async () => {
    const { repo, audit, service, notifications } = setup({ current: { ratings: [rated(c1, 80)] } });
    await expect(service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" })).rejects.toThrow();
    expect(repo.markFinalized).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
    expect(notifications.events).toHaveLength(0);
  });

  it("refuses to finalize an evaluation that is already finalized", async () => {
    const { repo, service } = setup({ current: { status: "FINALIZED" } });
    await expect(service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" })).rejects.toThrow(/already/i);
    expect(repo.markFinalized).not.toHaveBeenCalled();
  });

  it("refuses to finalize while the attachment is still active", async () => {
    const { repo, service } = setup({ attachment: { status: "ACTIVE" } });
    await expect(service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" })).rejects.toThrow();
    expect(repo.markFinalized).not.toHaveBeenCalled();
  });

  it("finalizes, freezes the industry evaluation, completes the attachment and audits without scores", async () => {
    const { repo, audit, service, notifications } = setup();
    await service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" });
    expect(repo.markFinalized).toHaveBeenCalledWith(
      expect.anything(),
      { id: "f1", userId: "u1", outcome: "SATISFACTORY", overallScore: "76.00", industryVersionId: "v1" },
    );
    expect(repo.completeAttachment).toHaveBeenCalledWith(
      expect.anything(),
      { id: "a1", fromStatus: "COMPLETION_PENDING", outcome: "SATISFACTORY" },
    );
    expect(audit.record.mock.calls.map((call) => call[1].action)).toEqual([
      "FINAL_EVALUATION_FINALIZED",
      "ATTACHMENT_COMPLETED",
    ]);
    expect(JSON.stringify(audit.record.mock.calls)).not.toContain("76.00");
    expect(notifications.events[0]).toMatchObject({
      key: "FINAL_EVALUATION_FINALIZED",
      params: { recipientUserIds: ["student-user-a1"], actorUserId: supervisor.userId, entityId: "f1" },
    });
  });

  it("rejects finalization when its notification write fails", async () => {
    const { repo, service, notifications } = setup();
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" })).rejects.toThrow(
      "notification unavailable",
    );
    expect(repo.markFinalized).toHaveBeenCalled();
  });

  it("records the outcome on an ENDED_EARLY attachment without a completion audit", async () => {
    const { repo, audit, service } = setup({ attachment: { status: "ENDED_EARLY" } });
    await service.finalize(supervisor, "a1", { outcome: "INCOMPLETE" });
    expect(repo.completeAttachment).toHaveBeenCalledWith(
      expect.anything(),
      { id: "a1", fromStatus: "ENDED_EARLY", outcome: "INCOMPLETE" },
    );
    expect(audit.record.mock.calls.map((call) => call[1].action)).toEqual(["FINAL_EVALUATION_FINALIZED"]);
  });

  it("requires a saved industry evaluation and rolls back audit failures", async () => {
    const missing = setup({ industryVersionId: null });
    await expect(missing.service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" }))
      .rejects.toThrow(/industry evaluation/i);
    expect(missing.repo.markFinalized).not.toHaveBeenCalled();

    const failing = setup({ auditFails: true });
    await expect(failing.service.finalize(supervisor, "a1", { outcome: "SATISFACTORY" }))
      .rejects.toThrow(/audit unavailable/i);
  });
});
