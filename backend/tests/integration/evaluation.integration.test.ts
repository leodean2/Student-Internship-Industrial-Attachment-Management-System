import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaTerminationRepository } from "../../src/modules/attachment-termination/termination.repository";
import { TerminationService } from "../../src/modules/attachment-termination/termination.service";
import { PrismaEvaluationCriterionRepository } from "../../src/modules/evaluation-criterion/evaluation-criteria.repository";
import { FinalEvaluationAdminService } from "../../src/modules/final-evaluation/final-evaluation-admin.service";
import { PrismaFinalEvaluationResultsRepository } from "../../src/modules/final-evaluation/final-evaluation-results.repository";
import { FinalEvaluationStudentService } from "../../src/modules/final-evaluation/final-evaluation-student.service";
import { PrismaFinalEvaluationRepository } from "../../src/modules/final-evaluation/final-evaluation.repository";
import { FinalEvaluationService } from "../../src/modules/final-evaluation/final-evaluation.service";
import { PrismaIndustryEvaluationRepository } from "../../src/modules/industry-evaluation/industry-evaluation.repository";
import { IndustryEvaluationService } from "../../src/modules/industry-evaluation/industry-evaluation.service";
import { createTestNotificationEmitter } from "../helpers/notification-emitter";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_EVALUATION_WORKFLOW_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const applicationName = `evaluation-${run}`;

const failingAudit: Pick<AuditRepository, "record"> = {
  record: async () => {
    throw new Error("injected audit failure");
  },
};

describe.skipIf(!connectionString || !enabled || !disposable)(
  "industry and final evaluations on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    let adminId: string;
    let organizationId: string;
    let orgProfileId: string;
    let orgUserId: string;
    const userIds: string[] = [];
    const studentIds: string[] = [];
    const uniIds: string[] = [];
    const applicationIds: string[] = [];
    const attachmentIds: string[] = [];
    const categoryIds: string[] = [];

    const runTx = () => prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 });
    const audit = () => new PrismaAuditRepository();
    const criteriaRepo = () => new PrismaEvaluationCriterionRepository();
    const industry = (repo = new PrismaIndustryEvaluationRepository(), log: Pick<AuditRepository, "record"> = audit()) =>
      new IndustryEvaluationService({
        repo,
        criteria: criteriaRepo(),
        audit: log,
        runTx: runTx(),
        notifications: createTestNotificationEmitter().emitter,
      });
    const finals = (repo = new PrismaFinalEvaluationRepository(), log: Pick<AuditRepository, "record"> = audit()) =>
      new FinalEvaluationService({
        repo,
        criteria: criteriaRepo(),
        audit: log,
        runTx: runTx(),
        notifications: createTestNotificationEmitter().emitter,
      });
    const resultsRepo = () => new PrismaFinalEvaluationResultsRepository();
    const adminService = () => new FinalEvaluationAdminService({
      repo: resultsRepo(),
      audit: audit(),
      runTx: runTx(),
      notifications: createTestNotificationEmitter().emitter,
    });
    const studentService = () => new FinalEvaluationStudentService({ repo: resultsRepo(), runTx: runTx() });
    const terminations = () =>
      new TerminationService({
        repo: new PrismaTerminationRepository(),
        audit: audit(),
        runTx: runTx(),
        notifications: createTestNotificationEmitter().emitter,
      });

    const actor = (userId: string, role: string, profileIds: object = {}) =>
      ({
        userId,
        status: "ACTIVE",
        roles: new Set([role]),
        profileIds: { organizationSupervisor: [], ...profileIds },
      }) as unknown as ActorContext;

    async function createUser(label: string) {
      const id = randomUUID();
      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          email: `evaluation-${run}-${label}-${id}@example.test`,
          passwordHash: "integration-hash",
          name: `Evaluation ${label}`,
          status: "ACTIVE",
        },
      });
      return id;
    }

    async function createUniversitySupervisor() {
      const userId = await createUser("university");
      const profileId = randomUUID();
      uniIds.push(profileId);
      await prisma.universitySupervisorProfile.create({ data: { id: profileId, userId } });
      return { userId, profileId, actor: actor(userId, "UNIVERSITY_SUPERVISOR", { universitySupervisor: profileId }) };
    }

    async function createFixture(status: "ACTIVE" | "COMPLETION_PENDING" | "ENDED_EARLY" = "COMPLETION_PENDING") {
      const uni = await createUniversitySupervisor();
      const studentUserId = await createUser("student");
      const studentId = randomUUID();
      studentIds.push(studentId);
      await prisma.studentProfile.create({
        data: {
          id: studentId,
          userId: studentUserId,
          registrationDepartmentCode: "CIT",
          registrationNumber: `CIT-${run}-${randomUUID().slice(0, 8).toUpperCase()}`,
        },
      });
      const applicationId = randomUUID();
      const id = randomUUID();
      applicationIds.push(applicationId);
      attachmentIds.push(id);
      await prisma.attachmentApplication.create({
        data: {
          id: applicationId,
          studentId,
          organizationId,
          createdById: studentUserId,
          status: "ACCEPTED",
          reviewedById: adminId,
          reviewedAt: new Date(),
          claimedBySupervisorId: orgProfileId,
          claimedAt: new Date(),
        },
      });
      const today = new Date(new Date().toISOString().slice(0, 10));
      await prisma.attachment.create({
        data: {
          id,
          applicationId,
          studentId,
          organizationId,
          organizationSupervisorId: orgProfileId,
          universitySupervisorId: uni.profileId,
          status,
          startDate: new Date(today.getTime() - 60 * 86_400_000),
          endDate: new Date(today.getTime() - 86_400_000),
          reportingPeriodLengthDays: 7,
        },
      });
      return {
        id,
        uni: uni.actor,
        uniUserId: uni.userId,
        student: actor(studentUserId, "STUDENT", { student: studentId }),
        org: actor(orgUserId, "ORGANIZATION_SUPERVISOR", {
          organizationSupervisor: [{ profileId: orgProfileId, organizationId }],
        }),
        admin: actor(adminId, "ADMIN"),
      };
    }
    type Fixture = Awaited<ReturnType<typeof createFixture>>;

    const criteriaOf = (type: "INDUSTRY" | "FINAL") =>
      prisma.evaluationCriterion.findMany({ where: { evaluationType: type, isActive: true }, orderBy: { sortOrder: "asc" } });
    const industryInput = async (rating = 80, comment: string | null = null) => ({
      ratings: (await criteriaOf("INDUSTRY")).map((c, index) => ({
        criterionId: c.id,
        rating,
        comment: index === 0 ? comment : null,
      })),
    });
    const finalInput = async (rating = 70) => ({
      ratings: (await criteriaOf("FINAL")).map((c) => ({ criterionId: c.id, rating, comment: null })),
    });

    async function prepare(f: Fixture, withIndustry = true) {
      if (withIndustry) await industry().saveForOrganizationSupervisor(f.org, f.id, await industryInput());
      await finals().saveDraft(f.uni, f.id, await finalInput());
    }
    const finalize = (f: Fixture, svc = finals(), outcome: "SATISFACTORY" | "UNSATISFACTORY" | "INCOMPLETE" = "SATISFACTORY") =>
      svc.finalize(f.uni, f.id, { outcome });
    const attachmentRow = (id: string) => prisma.attachment.findUniqueOrThrow({ where: { id } });

    async function waitForLockWait() {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const rows = await prisma.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
             WHERE application_name = ${applicationName} AND state = 'active' AND wait_event_type = 'Lock'
          ) AS waiting`;
        if (rows[0]?.waiting) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("No database lock wait was observed.");
    }

    async function race(
      repo: any,
      method: string,
      first: (held: any) => Promise<unknown>,
      second: () => Promise<unknown>,
    ) {
      let signal!: () => void;
      let release!: () => void;
      const locked = new Promise<void>((resolve) => { signal = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const original = repo[method].bind(repo);
      repo[method] = async (...args: unknown[]) => {
        const row = await original(...args);
        signal();
        await gate;
        return row;
      };
      const a = first(repo);
      let b: Promise<unknown> | undefined;
      try {
        await Promise.race([locked, a]);
        b = second();
        b.catch(() => undefined);
        await waitForLockWait();
      } finally {
        release();
      }
      return Promise.allSettled([a, b!]);
    }

    async function cleanup() {
      if (!prisma) return;
      const finalRows = await prisma.finalEvaluation.findMany({
        where: { attachmentId: { in: attachmentIds } },
        select: { id: true },
      });
      const finalIds = finalRows.map((row) => row.id);
      const industryRows = await prisma.industryEvaluation.findMany({
        where: { attachmentId: { in: attachmentIds } },
        select: { id: true },
      });
      const industryIds = industryRows.map((row) => row.id);
      await prisma.auditLog.deleteMany({
        where: {
          OR: [
            { targetId: { in: [...finalIds, ...industryIds, ...attachmentIds] } },
            { actorUserId: { in: userIds } },
          ],
        },
      });
      await prisma.finalEvaluation.updateMany({
        where: { id: { in: finalIds } },
        data: { supersededByFinalEvaluationId: null },
      });
      await prisma.finalEvaluationRating.deleteMany({ where: { finalEvaluationId: { in: finalIds } } });
      await prisma.finalEvaluation.deleteMany({ where: { id: { in: finalIds } } });
      await prisma.industryEvaluationRating.deleteMany({ where: { industryEvaluationId: { in: industryIds } } });
      await prisma.industryEvaluationVersion.deleteMany({ where: { industryEvaluationId: { in: industryIds } } });
      await prisma.industryEvaluation.deleteMany({ where: { id: { in: industryIds } } });
      await prisma.terminationRecord.deleteMany({ where: { attachmentId: { in: attachmentIds } } });
      await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds.splice(0) } } });
      await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds.splice(0) } } });
      await prisma.terminationReasonCategory.deleteMany({ where: { id: { in: categoryIds.splice(0) } } });
      await prisma.universitySupervisorProfile.deleteMany({ where: { id: { in: uniIds.splice(0) } } });
      await prisma.organizationSupervisorProfile.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.studentProfile.deleteMany({ where: { id: { in: studentIds.splice(0) } } });
      await prisma.organization.deleteMany({ where: { proposedByUserId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
    }

    beforeAll(async () => {
      if (!connectionString) return;
      if (process.env.NEON_BRANCH !== "test") throw new Error("Refusing unless NEON_BRANCH=test.");
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db" || target.hostname.includes("-pooler")) {
        throw new Error("Refusing to run outside direct test_db.");
      }
      target.searchParams.set("application_name", applicationName);
      prisma = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: target.toString(),
          max: 10,
          maxLifetimeSeconds: 240,
          idleTimeoutMillis: 30_000,
        }),
      });
      await prisma.$connect();
      for (const type of ["INDUSTRY", "FINAL"] as const) {
        const total = (await criteriaOf(type)).reduce((sum, c) => sum + Number(c.weight), 0);
        if (Math.round(total * 100) !== 10_000) throw new Error(`Active ${type} criteria must total 100.`);
      }
    }, 60_000);

    beforeEach(async () => {
      await cleanup();
      adminId = await createUser("admin");
      organizationId = randomUUID();
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: `Evaluation ${run}`,
          status: "ACTIVE",
          proposedByUserId: adminId,
          approvedByUserId: adminId,
          approvedAt: new Date(),
        },
      });
      orgUserId = await createUser("organization");
      orgProfileId = randomUUID();
      await prisma.organizationSupervisorProfile.create({
        data: { id: orgProfileId, userId: orgUserId, organizationId },
      });
    }, 60_000);

    afterAll(async () => {
      if (!prisma) return;
      await cleanup();
      await prisma.$disconnect();
    }, 60_000);

    it("versions industry saves only on change and keeps contents out of the audit trail", async () => {
      const f = await createFixture("ACTIVE");
      const save = async (input: Awaited<ReturnType<typeof industryInput>>) =>
        industry().saveForOrganizationSupervisor(f.org, f.id, input);
      const first = await save(await industryInput(80));
      expect(first.versions).toHaveLength(1);
      expect((first.versions[0]!.snapshot as { code: string; name: string; weight: string; rating: number }[])[0])
        .toMatchObject({ rating: 80 });

      expect((await save(await industryInput(80))).versions).toHaveLength(1);
      const changed = await save(await industryInput(90, "secret-comment-xyz"));
      expect(changed.versions.map((v) => v.versionNumber)).toEqual([1, 2]);
      expect(changed.submittedByUserId).toBe(orgUserId);

      const events = await prisma.auditLog.findMany({ where: { targetId: changed.id } });
      expect(events).toHaveLength(2);
      expect(JSON.stringify(events.map((e) => e.metadata))).not.toContain("secret-comment-xyz");
    });

    it("creates one industry evaluation for two concurrent first saves", async () => {
      const f = await createFixture("ACTIVE");
      const input = await industryInput();
      const save = () => industry().saveForOrganizationSupervisor(f.org, f.id, input);
      const results = await Promise.allSettled([save(), save()]);
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await prisma.industryEvaluation.count({ where: { attachmentId: f.id } })).toBe(1);
      expect(await prisma.industryEvaluationVersion.count({ where: { industryEvaluation: { attachmentId: f.id } } })).toBe(1);
    });

    it("creates one final draft for two concurrent first saves", async () => {
      const f = await createFixture();
      const input = await finalInput();
      const save = () => finals().saveDraft(f.uni, f.id, input);
      const results = await Promise.allSettled([save(), save()]);
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(await prisma.finalEvaluation.count({ where: { attachmentId: f.id, supersededAt: null } })).toBe(1);
      const draft = await prisma.finalEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } });
      expect(await prisma.auditLog.count({ where: { targetId: draft.id, action: "FINAL_EVALUATION_CREATED" } })).toBe(1);
    });

    it("makes a draft save wait for the FINAL criteria lock", async () => {
      const f = await createFixture();
      let release!: () => void;
      let held!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const holding = new Promise<void>((resolve) => { held = resolve; });
      const holder = prisma.$transaction(
        async (tx) => {
          await criteriaRepo().lockType(tx as never, "FINAL");
          held();
          await gate;
        },
        { timeout: 60_000 },
      );
      await holding;
      const save = finals().saveDraft(f.uni, f.id, await finalInput());
      save.catch(() => undefined);
      try {
        await waitForLockWait();
      } finally {
        release();
      }
      await holder;
      await expect(save).resolves.toMatchObject({ status: "DRAFT" });
    });

    it("lets only one of two concurrent finalizations win", async () => {
      const f = await createFixture();
      await prepare(f);
      const results = await race(
        new PrismaFinalEvaluationRepository(),
        "lockAttachment",
        (held) => finalize(f, finals(held)),
        () => finalize(f),
      );
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
      expect(await prisma.finalEvaluation.count({ where: { attachmentId: f.id, status: "FINALIZED" } })).toBe(1);
      expect(await attachmentRow(f.id)).toMatchObject({ status: "COMPLETED", outcome: "SATISFACTORY" });
    });

    it("refuses an industry save that waited behind a finalization and keeps the frozen version", async () => {
      const f = await createFixture();
      await prepare(f);
      const results = await race(
        new PrismaFinalEvaluationRepository(),
        "lockAttachment",
        (held) => finalize(f, finals(held)),
        async () => industry().saveForOrganizationSupervisor(f.org, f.id, await industryInput(95)),
      );
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
      const final = await prisma.finalEvaluation.findFirstOrThrow({
        where: { attachmentId: f.id },
        include: { industryEvaluationVersionUsed: true },
      });
      expect(final.industryEvaluationVersionUsed?.versionNumber).toBe(1);
      expect(await prisma.industryEvaluationVersion.count({ where: { industryEvaluation: { attachmentId: f.id } } })).toBe(1);
      expect(await prisma.industryEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } }))
        .toMatchObject({ isLocked: true });
    });

    it("freezes the newest industry version when a finalization waits behind an industry save", async () => {
      const f = await createFixture();
      await prepare(f);
      const changed = await industryInput(95);
      const results = await race(
        new PrismaIndustryEvaluationRepository(),
        "lockAttachment",
        (held) => industry(held).saveForOrganizationSupervisor(f.org, f.id, changed),
        () => finalize(f),
      );
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      const final = await prisma.finalEvaluation.findFirstOrThrow({
        where: { attachmentId: f.id },
        include: { industryEvaluationVersionUsed: true },
      });
      expect(final.industryEvaluationVersionUsed?.versionNumber).toBe(2);
    });

    it("refuses a termination that waited behind a finalization", async () => {
      const f = await createFixture();
      await prepare(f);
      const category = await prisma.terminationReasonCategory.create({
        data: {
          id: randomUUID(),
          code: `EV_${run}_RACE`,
          name: "Evaluation race",
          requiresAdminClearanceForReapplication: false,
        },
      });
      categoryIds.push(category.id);
      const results = await race(
        new PrismaFinalEvaluationRepository(),
        "lockAttachment",
        (held) => finalize(f, finals(held)),
        () =>
          terminations().terminate(f.student, {
            attachmentId: f.id,
            reasonCategoryId: category.id,
            reasonDescription: "The placement is no longer workable",
          }),
      );
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
      expect(await attachmentRow(f.id)).toMatchObject({ status: "COMPLETED" });
      expect(await prisma.terminationRecord.count({ where: { attachmentId: f.id } })).toBe(0);
    });

    it("rolls back every finalization write when the audit write fails", async () => {
      const f = await createFixture();
      await prepare(f);
      await expect(finalize(f, finals(new PrismaFinalEvaluationRepository(), failingAudit))).rejects.toThrow(
        "injected audit failure",
      );
      expect(await attachmentRow(f.id)).toMatchObject({ status: "COMPLETION_PENDING", outcome: null });
      expect(await prisma.finalEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } }))
        .toMatchObject({ status: "DRAFT", overallScore: null, finalizedAt: null, industryEvaluationVersionIdUsed: null });
      expect(await prisma.industryEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } }))
        .toMatchObject({ isLocked: false, lockedAt: null });
    });

    it("records the outcome on an ENDED_EARLY attachment without changing its status", async () => {
      const f = await createFixture("ENDED_EARLY");
      await prepare(f);
      await finalize(f, finals(), "INCOMPLETE");
      expect(await attachmentRow(f.id)).toMatchObject({ status: "ENDED_EARLY", outcome: "INCOMPLETE" });
      const final = await prisma.finalEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } });
      expect(final).toMatchObject({ status: "FINALIZED" });
      expect(final.industryEvaluationVersionIdUsed).not.toBeNull();
      expect(final.overallScore?.toFixed(2)).toBe("70.00");
    });

    it("reopens, supersedes, hides the result from the student and re-finalizes on the same industry version", async () => {
      const f = await createFixture();
      await prepare(f);
      await finalize(f);
      const first = await prisma.finalEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } });
      expect(await studentService().get(f.student, f.id)).toMatchObject({ overallScore: "70.00" });

      await adminService().reopen(f.admin, f.id, { reason: "Grading error found on review." });
      const rows = await prisma.finalEvaluation.findMany({ where: { attachmentId: f.id }, orderBy: { createdAt: "asc" } });
      expect(rows).toHaveLength(2);
      expect(rows.filter((row) => row.supersededAt === null)).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: first.id, status: "FINALIZED", supersededByFinalEvaluationId: rows[1]!.id });
      expect(rows[1]).toMatchObject({ status: "DRAFT", overallScore: null });
      expect(await prisma.finalEvaluationRating.count({ where: { finalEvaluationId: rows[1]!.id } })).toBe(0);
      expect(await attachmentRow(f.id)).toMatchObject({ status: "COMPLETION_PENDING", outcome: null });
      await expect(studentService().get(f.student, f.id)).rejects.toThrow(/not found/i);
      expect(await adminService().history(f.admin, f.id)).toHaveLength(1);
      await expect(
        industry().saveForOrganizationSupervisor(f.org, f.id, await industryInput(99)),
      ).rejects.toThrow(/locked/i);

      await finals().saveDraft(f.uni, f.id, await finalInput(90));
      await finalize(f, finals(), "UNSATISFACTORY");
      const current = await prisma.finalEvaluation.findFirstOrThrow({ where: { attachmentId: f.id, supersededAt: null } });
      expect(current.industryEvaluationVersionIdUsed).toBe(first.industryEvaluationVersionIdUsed);
      expect(current.overallScore?.toFixed(2)).toBe("90.00");
      expect(await attachmentRow(f.id)).toMatchObject({ status: "COMPLETED", outcome: "UNSATISFACTORY" });
      expect(await adminService().history(f.admin, f.id)).toHaveLength(2);
      expect(await studentService().get(f.student, f.id)).toMatchObject({ overallScore: "90.00" });
    });

    it("keeps drafts private and refuses writes from people who are not assigned", async () => {
      const f = await createFixture();
      await prepare(f);
      await expect(adminService().history(f.admin, f.id)).rejects.toThrow(/not found/i);
      await expect(studentService().get(f.student, f.id)).rejects.toThrow(/not found/i);
      const stranger = await createUniversitySupervisor();
      await expect(finals().saveDraft(stranger.actor, f.id, await finalInput())).rejects.toThrow(/not found/i);
      await finalize(f);
      await expect(
        industry().saveForOrganizationSupervisor(f.org, f.id, await industryInput(10)),
      ).rejects.toThrow(/COMPLETED/i);
    });

    it("enforces the evaluation CHECK constraints and the one-current-evaluation index", async () => {
      const f = await createFixture();
      await prepare(f);
      const draft = await prisma.finalEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } });
      const industryRow = await prisma.industryEvaluation.findFirstOrThrow({ where: { attachmentId: f.id } });

      await expect(prisma.$executeRaw`UPDATE final_evaluations SET "status" = 'FINALIZED' WHERE "id" = ${draft.id}`)
        .rejects.toThrow(/check constraint/i);
      await expect(prisma.$executeRaw`UPDATE industry_evaluations SET "isLocked" = true WHERE "id" = ${industryRow.id}`)
        .rejects.toThrow(/check constraint/i);
      await expect(
        prisma.$executeRaw`
          INSERT INTO final_evaluations ("id", "attachmentId", "universitySupervisorId", "status", "createdAt", "updatedAt")
          VALUES (gen_random_uuid()::text, ${f.id}, ${f.uniUserId}, 'DRAFT',
                  (clock_timestamp() AT TIME ZONE 'UTC'), (clock_timestamp() AT TIME ZONE 'UTC'))`,
      ).rejects.toThrow(/uq_final_evaluation_one_current_per_attachment/);

      const other = await createFixture();
      await finals().saveDraft(other.uni, other.id, { ratings: [] });
      const otherDraft = await prisma.finalEvaluation.findFirstOrThrow({ where: { attachmentId: other.id } });
      const [criterion] = await criteriaOf("FINAL");
      await expect(
        prisma.finalEvaluationRating.create({
          data: { finalEvaluationId: otherDraft.id, criterionId: criterion!.id, rating: 101 },
        }),
      ).rejects.toThrow(/ck_final_rating_range/);
    });
  },
  180_000,
);
