import { Prisma, type EvaluationCriterion, type IndustryEvaluation } from "@prisma/client";
import { describe, expect, it } from "vitest";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import type { AuditEvent } from "../../src/modules/audit/audit.repository";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type {
  AttachmentForIndustryEvaluation,
  IndustryEvaluationRecord,
  IndustryEvaluationRepository,
} from "../../src/modules/industry-evaluation/industry-evaluation.repository";
import { IndustryEvaluationService } from "../../src/modules/industry-evaluation/industry-evaluation.service";
import type { SaveIndustryEvaluationInput } from "../../src/modules/industry-evaluation/industry-evaluation.validation";
import type { EvaluationCriterionRepository } from "../../src/modules/evaluation-criterion/evaluation-criteria.repository";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const CRITERION_IDS = [
  "10000000-0000-4000-8000-000000000001",
  "10000000-0000-4000-8000-000000000002",
];
const ATTACHMENT_ID = "20000000-0000-4000-8000-000000000001";
const STUDENT_USER_ID = "30000000-0000-4000-8000-000000000001";
const ORG_PROFILE_ID = "40000000-0000-4000-8000-000000000001";
const UNI_PROFILE_ID = "50000000-0000-4000-8000-000000000001";
const PRIVATE_COMMENT = "Evidence retained for the evaluation.";

const actorOf = (
  userId: string,
  role: "ORGANIZATION_SUPERVISOR" | "UNIVERSITY_SUPERVISOR" | "STUDENT",
  profileIds: { organizationSupervisor?: Array<{ profileId: string; organizationId: string }>; universitySupervisor?: string; student?: string } = {},
): ActorContext =>
  ({
    userId,
    status: "ACTIVE",
    roles: new Set([role]),
    profileIds: { organizationSupervisor: [], ...profileIds },
  }) as unknown as ActorContext;

const orgSupervisor = actorOf("org-user", "ORGANIZATION_SUPERVISOR", {
  organizationSupervisor: [{ profileId: ORG_PROFILE_ID, organizationId: "org-1" }],
});
const uniSupervisor = actorOf("uni-user", "UNIVERSITY_SUPERVISOR", { universitySupervisor: UNI_PROFILE_ID });
const student = actorOf(STUDENT_USER_ID, "STUDENT", { student: "student-profile" });

const attachmentOf = (over: Partial<AttachmentForIndustryEvaluation> = {}): AttachmentForIndustryEvaluation => ({
  id: ATTACHMENT_ID,
  status: "ACTIVE",
  organizationId: "org-1",
  organizationSupervisorId: ORG_PROFILE_ID,
  universitySupervisorId: UNI_PROFILE_ID,
  studentUserId: STUDENT_USER_ID,
  hasFinalizedEvaluation: false,
  ...over,
});

const criteria: EvaluationCriterion[] = [
  {
    id: CRITERION_IDS[0]!,
    code: "IND-QUALITY",
    evaluationType: "INDUSTRY",
    name: "Quality of work",
    weight: new Prisma.Decimal("60.00"),
    isActive: true,
    sortOrder: 1,
    createdByUserId: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  },
  {
    id: CRITERION_IDS[1]!,
    code: "IND-PROFESSIONALISM",
    evaluationType: "INDUSTRY",
    name: "Professionalism",
    weight: new Prisma.Decimal("40.00"),
    isActive: true,
    sortOrder: 2,
    createdByUserId: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  },
];

const input: SaveIndustryEvaluationInput = {
  ratings: [
    { criterionId: CRITERION_IDS[0]!, rating: 90, comment: PRIVATE_COMMENT },
    { criterionId: CRITERION_IDS[1]!, rating: 80, comment: null },
  ],
};

function cloneEvaluation(record: IndustryEvaluationRecord): IndustryEvaluationRecord {
  return {
    ...record,
    ratings: record.ratings.map((rating) => ({ ...rating, criterion: { ...rating.criterion } })),
    versions: record.versions.map((version) => ({ ...version })),
  };
}

class FakeRepository implements IndustryEvaluationRepository {
  attachment = attachmentOf();
  evaluation: IndustryEvaluationRecord | null = null;
  calls: string[] = [];

  async findAttachment(_tx: Tx, id: string) {
    return id === ATTACHMENT_ID ? { ...this.attachment } : null;
  }

  async lockAttachment(_tx: Tx, id: string) {
    this.calls.push("lockAttachment");
    return this.findAttachment(_tx, id);
  }

  async findEvaluation(_tx: Tx) {
    return this.evaluation ? cloneEvaluation(this.evaluation) : null;
  }

  async lockEvaluation(_tx: Tx) {
    this.calls.push("lockEvaluation");
    return this.evaluation ? cloneEvaluation(this.evaluation) : null;
  }

  async createEvaluationIfMissing(
    _tx: Tx,
    inputData: { attachmentId: string; submittedByUserId: string },
  ): Promise<void> {
    if (this.evaluation) return;
    const now = new Date("2026-12-11T10:00:00.000Z");
    const row = {
      id: "60000000-0000-4000-8000-000000000001",
      ...inputData,
      isLocked: false,
      lockedAt: null,
      createdAt: now,
      updatedAt: now,
    } as IndustryEvaluation;
    this.evaluation = this.recordOf(row, [], []);
  }

  async updateSubmitter(_tx: Tx, inputData: { id: string; submittedByUserId: string }) {
    if (!this.evaluation || this.evaluation.id !== inputData.id || this.evaluation.isLocked) return false;
    this.evaluation = { ...this.evaluation, submittedByUserId: inputData.submittedByUserId };
    return true;
  }

  async replaceRatings(_tx: Tx, evaluationId: string, ratings: readonly { criterionId: string; rating: number; comment: string | null }[]) {
    if (!this.evaluation || this.evaluation.id !== evaluationId) throw new Error("Missing evaluation");
    const at = new Date("2026-12-11T10:00:00.000Z");
    this.evaluation = {
      ...this.evaluation,
      ratings: ratings.map((rating) => ({
        id: `rating-${rating.criterionId}`,
        industryEvaluationId: evaluationId,
        ...rating,
        criterion: criteria.find((criterion) => criterion.id === rating.criterionId)!,
      })),
      updatedAt: at,
    };
  }

  async insertVersion(_tx: Tx, inputData: { evaluationId: string; versionNumber: number; snapshot: readonly object[] }) {
    if (!this.evaluation || this.evaluation.id !== inputData.evaluationId) throw new Error("Missing evaluation");
    this.evaluation = {
      ...this.evaluation,
      versions: [
        ...this.evaluation.versions,
        {
          id: `version-${inputData.versionNumber}`,
          industryEvaluationId: inputData.evaluationId,
          versionNumber: inputData.versionNumber,
          snapshot: inputData.snapshot as Prisma.JsonArray,
          savedAt: new Date(`2026-12-11T10:0${inputData.versionNumber}:00.000Z`),
        },
      ],
    };
  }

  private recordOf(
    row: IndustryEvaluation,
    ratings: IndustryEvaluationRecord["ratings"],
    versions: IndustryEvaluationRecord["versions"],
  ): IndustryEvaluationRecord {
    return { ...row, ratings, versions } as IndustryEvaluationRecord;
  }
}

function build() {
  const repo = new FakeRepository();
  const events: AuditEvent[] = [];
  let auditFails = false;
  const criteriaRepo = {
    lockType: async (_tx: Tx, type: string) => {
      repo.calls.push(`lockCriteria:${type}`);
    },
    findActiveByType: async () => criteria,
  } as unknown as Pick<EvaluationCriterionRepository, "lockType" | "findActiveByType">;
  const audit = {
    record: async (_tx: Tx, event: AuditEvent) => {
      if (auditFails) throw new Error("audit unavailable");
      events.push(event);
    },
  };
  const runTx: TxRunner = async (fn) => {
    const previous = repo.evaluation ? cloneEvaluation(repo.evaluation) : null;
    const previousEvents = events.length;
    const notificationCount = notifications.events.length;
    try {
      return await fn({} as Tx);
    } catch (error) {
      repo.evaluation = previous;
      events.length = previousEvents;
      notifications.events.length = notificationCount;
      throw error;
    }
  };
  const notifications = createTestNotificationEmitter();
  return {
    service: new IndustryEvaluationService({
      repo,
      criteria: criteriaRepo,
      audit,
      runTx,
      notifications: notifications.emitter,
    }),
    repo,
    events,
    notifications,
    failAudit: () => (auditFails = true),
  };
}

describe("IndustryEvaluationService", () => {
  it("saves complete ratings, creates a version, and audits metadata only", async () => {
    const { service, repo, events, notifications } = build();
    const view = await service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input);

    expect(view).toMatchObject({
      attachmentId: ATTACHMENT_ID,
      submittedByUserId: orgSupervisor.userId,
      ratings: [
        { code: "IND-QUALITY", rating: 90, comment: PRIVATE_COMMENT },
        { code: "IND-PROFESSIONALISM", rating: 80, comment: null },
      ],
      versions: [{ versionNumber: 1 }],
    });
    expect(view.versions[0]?.snapshot).toEqual([
      { code: "IND-QUALITY", name: "Quality of work", weight: "60.00", rating: 90, comment: PRIVATE_COMMENT },
      { code: "IND-PROFESSIONALISM", name: "Professionalism", weight: "40.00", rating: 80, comment: null },
    ]);
    expect(repo.calls.slice(0, 3)).toEqual(["lockAttachment", "lockCriteria:INDUSTRY", "lockEvaluation"]);
    expect(events).toEqual([
      expect.objectContaining({
        action: "INDUSTRY_EVALUATION_SAVED",
        metadata: { versionNumber: 1 },
      }),
    ]);
    expect(JSON.stringify(events[0]?.metadata)).not.toContain(PRIVATE_COMMENT);
    expect(notifications.events[0]).toMatchObject({
      key: "INDUSTRY_EVALUATION_FIRST_SAVED",
      params: {
        recipientUserIds: ["university-user-" + ATTACHMENT_ID],
        actorUserId: orgSupervisor.userId,
        entityId: view.id,
      },
    });
  });

  it("requires exactly one rating for every active industry criterion", async () => {
    const { service, repo } = build();
    await expect(
      service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, { ratings: input.ratings.slice(0, 1) }),
    ).rejects.toMatchObject({
      details: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/every active industry criterion/i) })]),
    });
    await expect(
      service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, {
        ratings: [...input.ratings, input.ratings[0]!],
      }),
    ).rejects.toMatchObject({
      details: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/exactly once/i) })]),
    });
    await expect(
      service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, {
        ratings: [{ ...input.ratings[0]!, criterionId: "70000000-0000-4000-8000-000000000001" }, input.ratings[1]!],
      }),
    ).rejects.toMatchObject({
      details: expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/not active/i) })]),
    });
    expect(repo.evaluation).toBeNull();
  });

  it("appends immutable versions when the supervisor edits the evaluation", async () => {
    const { service, notifications } = build();
    const first = await service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input);
    const second = await service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, {
      ratings: input.ratings.map((rating, index) => ({
        ...rating,
        rating: index === 0 ? 50 : rating.rating,
      })),
    });

    expect(second.versions.map((version) => version.versionNumber)).toEqual([1, 2]);
    expect((second.versions[0]?.snapshot as Array<{ rating: number }>)[0]?.rating).toBe(90);
    expect((second.versions[1]?.snapshot as Array<{ rating: number }>)[0]?.rating).toBe(50);
    expect(first.versions[0]?.versionNumber).toBe(1);
    expect(notifications.events).toHaveLength(1);
  });

  it("does not create another version or audit event for an identical resave", async () => {
    const { service, repo, events, notifications } = build();
    const first = await service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input);
    const resaved = await service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input);

    expect(resaved.versions).toEqual(first.versions);
    expect(repo.evaluation?.versions).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(notifications.events).toHaveLength(1);
  });

  it("allows eligible statuses and refuses self-evaluation, wrong assignment, and finalized records", async () => {
    for (const status of ["ACTIVE", "COMPLETION_PENDING", "ENDED_EARLY"] as const) {
      const { service, repo } = build();
      repo.attachment = attachmentOf({ status });
      await expect(service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input)).resolves.toMatchObject({
        attachmentId: ATTACHMENT_ID,
      });
    }

    const self = build();
    self.repo.attachment = attachmentOf({ studentUserId: orgSupervisor.userId });
    await expect(self.service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input)).rejects.toThrow(/not found/i);

    const wrongOrg = build();
    wrongOrg.repo.attachment = attachmentOf({ organizationSupervisorId: "another-profile" });
    await expect(wrongOrg.service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input)).rejects.toThrow(/not found/i);

    const finalized = build();
    finalized.repo.attachment = attachmentOf({ hasFinalizedEvaluation: true });
    await expect(finalized.service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input)).rejects.toThrow(/locked/i);

    const completed = build();
    completed.repo.attachment = attachmentOf({ status: "COMPLETED" });
    await expect(completed.service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input)).rejects.toThrow(/cannot be saved/i);
    expect(completed.notifications.events).toHaveLength(0);
  });

  it("rolls the save back when the audit insert fails", async () => {
    const { service, repo, events, failAudit } = build();
    failAudit();
    await expect(service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input)).rejects.toThrow(/audit unavailable/i);
    expect(repo.evaluation).toBeNull();
    expect(events).toHaveLength(0);
  });

  it("rolls the first industry evaluation save back when notification fails", async () => {
    const { service, repo, notifications } = build();
    notifications.failEmit(new Error("notification unavailable"));
    await expect(service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input)).rejects.toThrow(
      "notification unavailable",
    );
    expect(repo.evaluation).toBeNull();
  });

  it("scopes reads to the assigned supervisor and hides the student subject", async () => {
    const { service } = build();
    await service.saveForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID, input);
    await expect(service.getForOrganizationSupervisor(orgSupervisor, ATTACHMENT_ID)).resolves.toMatchObject({
      attachmentId: ATTACHMENT_ID,
    });
    await expect(service.getForUniversitySupervisor(uniSupervisor, ATTACHMENT_ID)).resolves.toMatchObject({
      attachmentId: ATTACHMENT_ID,
    });
    await expect(service.getForOrganizationSupervisor(
      actorOf("other-org-user", "ORGANIZATION_SUPERVISOR", {
        organizationSupervisor: [{ profileId: "other-profile", organizationId: "org-1" }],
      }),
      ATTACHMENT_ID,
    )).rejects.toThrow(/not found/i);
    await expect(service.getForOrganizationSupervisor(student, ATTACHMENT_ID)).rejects.toThrow(/permission/i);
  });
});
