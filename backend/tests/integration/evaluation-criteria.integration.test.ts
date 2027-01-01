import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { EvaluationCriteriaService, type EvaluationCriteriaServiceDeps } from "../../src/modules/evaluation-criterion/evaluation-criteria.service";
import { PrismaEvaluationCriterionRepository } from "../../src/modules/evaluation-criterion/evaluation-criteria.repository";
import { DryRunRollback, seedEvaluationCriteria } from "../../src/modules/evaluation-criterion/evaluation-criteria.seed";
import type { SeedCriterion } from "../../src/modules/evaluation-criterion/evaluation-criteria.seed-data";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_EVALUATION_CRITERIA_INTEGRATION === "true";
const disposableConfirmed = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase();
const emailPrefix = `evaluation-${run.toLowerCase()}-`;
const registrationNumber = `TST-${String(Math.floor(Math.random() * 900) + 100)}-001/2099`;
const userIds: string[] = [];
const organizationIds: string[] = [];
const studentProfileIds: string[] = [];
const organizationSupervisorProfileIds: string[] = [];
const applicationIds: string[] = [];
const attachmentIds: string[] = [];
const industryEvaluationIds: string[] = [];
const criterionCodes = new Set<string>();

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

describe.skipIf(!connectionString || !enabled || !disposableConfirmed)(
  "evaluation criteria on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    let baselineActiveCriterionIds: string[] = [];

    function build(overrides: Partial<EvaluationCriteriaServiceDeps> = {}) {
      return new EvaluationCriteriaService({
        repo: new PrismaEvaluationCriterionRepository(),
        audit: new PrismaAuditRepository(),
        runTx: prismaTxRunner(prisma, { maxWait: 10_000, timeout: 30_000 }),
        ...overrides,
      });
    }

    async function createAdmin(label: string): Promise<ActorContext> {
      const id = randomUUID();
      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          email: `${emailPrefix}${label}-${id}@example.test`,
          name: `Evaluation ${label}`,
          passwordHash: "integration-hash",
          status: "ACTIVE",
          roles: { create: [{ role: "ADMIN" }] },
        },
      });
      return {
        userId: id,
        status: "ACTIVE",
        roles: new Set(["ADMIN"]),
        profileIds: { organizationSupervisor: [] },
      } as ActorContext;
    }

    const makeSet = (code: string, name: string, weight = "100") => ({
      criteria: [{ code, name, weight }],
    });

    async function cleanupFixtures() {
      if (!prisma) return;
      if (industryEvaluationIds.length > 0) {
        await prisma.industryEvaluationRating.deleteMany({
          where: { industryEvaluationId: { in: industryEvaluationIds } },
        });
        await prisma.industryEvaluation.deleteMany({ where: { id: { in: industryEvaluationIds.splice(0) } } });
      }
      if (attachmentIds.length > 0) {
        await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds.splice(0) } } });
      }
      if (applicationIds.length > 0) {
        await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds.splice(0) } } });
      }
      if (organizationSupervisorProfileIds.length > 0) {
        await prisma.organizationSupervisorProfile.deleteMany({
          where: { id: { in: organizationSupervisorProfileIds.splice(0) } },
        });
      }
      if (studentProfileIds.length > 0) {
        await prisma.studentProfile.deleteMany({ where: { id: { in: studentProfileIds.splice(0) } } });
      }
      if (organizationIds.length > 0) {
        await prisma.organization.deleteMany({ where: { id: { in: organizationIds.splice(0) } } });
      }
      if (criterionCodes.size > 0) {
        await prisma.evaluationCriterion.deleteMany({ where: { code: { in: [...criterionCodes] } } });
        criterionCodes.clear();
      }
      for (const id of userIds.splice(0)) {
        await prisma.$executeRaw`DELETE FROM audit_logs WHERE "actorUserId" = ${id}`;
        await prisma.userRole.deleteMany({ where: { userId: id } });
        await prisma.user.delete({ where: { id } });
      }
    }

    async function restoreBaselineCriteria() {
      if (baselineActiveCriterionIds.length > 0) {
        await prisma.evaluationCriterion.updateMany({
          where: { id: { in: baselineActiveCriterionIds } },
          data: { isActive: true },
        });
      }
      baselineActiveCriterionIds = [];
    }

    beforeAll(async () => {
      if (!connectionString) return;
      if (!enabled || !disposableConfirmed) {
        throw new Error("Set RUN_EVALUATION_CRITERIA_INTEGRATION=true and OUTBOX_TEST_DB_DISPOSABLE=true.");
      }
      if (process.env.NEON_BRANCH !== "test") {
        throw new Error("Refusing evaluation criteria integration tests unless NEON_BRANCH=test.");
      }
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db" || target.hostname.includes("-pooler")) {
        throw new Error("Use a direct TEST_DATABASE_URL for the test_db database.");
      }
      target.searchParams.set("application_name", `evaluation-criteria-${run.toLowerCase()}`);
      prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.toString(), max: 8 }) });
      await prisma.$connect();
    }, 60_000);

    beforeEach(async () => {
      await cleanupFixtures();
      const active = await prisma.evaluationCriterion.findMany({
        where: { isActive: true },
        select: { id: true },
      });
      baselineActiveCriterionIds = active.map((row) => row.id);
      await prisma.evaluationCriterion.updateMany({ data: { isActive: false } });
    }, 60_000);
    afterEach(restoreBaselineCriteria, 60_000);
    afterAll(async () => {
      if (!prisma) return;
      try {
        await restoreBaselineCriteria();
        await cleanupFixtures();
      } finally {
        await prisma.$disconnect();
      }
    }, 60_000);

    it("serializes concurrent replacements of the same evaluation type", async () => {
      const actor = await createAdmin("same-type");
      const service = build();
      const firstCodes = [`IND_${run}_A1`, `IND_${run}_A2`];
      const secondCodes = [`IND_${run}_B1`, `IND_${run}_B2`];
      [...firstCodes, ...secondCodes].forEach((code) => criterionCodes.add(code));
      const first = makeSet(firstCodes[0]!, "First A", "60");
      first.criteria.push({ code: firstCodes[1]!, name: "Second A", weight: "40" });
      const second = makeSet(secondCodes[0]!, "First B", "70");
      second.criteria.push({ code: secondCodes[1]!, name: "Second B", weight: "30" });

      await Promise.all([
        service.replaceActiveSet(actor, "INDUSTRY", first),
        service.replaceActiveSet(actor, "INDUSTRY", second),
      ]);

      const active = await prisma.evaluationCriterion.findMany({
        where: { evaluationType: "INDUSTRY", isActive: true, code: { in: [...firstCodes, ...secondCodes] } },
      });
      expect(active).toHaveLength(2);
      expect(active.every((row) => row.code.startsWith(`IND_${run}_A`) || row.code.startsWith(`IND_${run}_B`))).toBe(true);
      const total = active.reduce((sum, row) => sum + Number(row.weight.toFixed(2)), 0);
      expect(total).toBe(100);
    });

    it("allows INDUSTRY and FINAL replacements to proceed under separate locks", async () => {
      const actor = await createAdmin("independent-locks");
      const reachedAudit = deferred();
      const releaseIndustry = deferred();
      const audit = new PrismaAuditRepository();
      const blockedAudit: EvaluationCriteriaServiceDeps["audit"] = {
        record: async (tx, event) => {
          if (event.targetId === "INDUSTRY") {
            reachedAudit.resolve();
            await releaseIndustry.promise;
          }
          await audit.record(tx, event);
        },
      };
      const industryCode = `IND_${run}_LOCK`;
      const finalCode = `FIN_${run}_LOCK`;
      criterionCodes.add(industryCode);
      criterionCodes.add(finalCode);
      const service = build({ audit: blockedAudit });
      const industry = service.replaceActiveSet(actor, "INDUSTRY", makeSet(industryCode, "Industry lock", "100"));

      try {
        await reachedAudit.promise;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finalOperation = build().replaceActiveSet(actor, "FINAL", makeSet(finalCode, "Final lock", "100"));
        const final = await Promise.race([
          finalOperation,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("FINAL replacement blocked behind INDUSTRY lock")), 5_000);
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
        expect(final[0]?.evaluationType).toBe("FINAL");
      } finally {
        releaseIndustry.resolve();
      }
      await industry;
    });

    it("turns a concurrent cross-type code collision into one conflict", async () => {
      const actor = await createAdmin("cross-type");
      const code = `IND_${run}_CROSS`;
      criterionCodes.add(code);
      const service = build();
      const outcomes = await Promise.allSettled([
        service.replaceActiveSet(actor, "INDUSTRY", makeSet(code, "Industry use")),
        service.replaceActiveSet(actor, "FINAL", makeSet(code, "Final use")),
      ]);

      expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rejected = outcomes.find((result) => result.status === "rejected");
      expect(rejected).toMatchObject({ reason: { status: 409 } });
    });

    it("rejects edits to a criterion referenced by a rating", async () => {
      const actor = await createAdmin("referenced");
      const criterionCode = `IND_${run}_REFERENCED`;
      criterionCodes.add(criterionCode);
      const service = build();
      const [savedCriterion] = await service.replaceActiveSet(actor, "INDUSTRY", makeSet(criterionCode, "Original name"));
      if (!savedCriterion) throw new Error("Criterion setup failed.");

      const studentId = randomUUID();
      const supervisorId = randomUUID();
      const organizationId = randomUUID();
      userIds.push(studentId, supervisorId);
      await prisma.user.createMany({
        data: [
          { id: studentId, email: `${emailPrefix}student-${studentId}@example.test`, name: "Student", passwordHash: "x", status: "ACTIVE" },
          { id: supervisorId, email: `${emailPrefix}supervisor-${supervisorId}@example.test`, name: "Supervisor", passwordHash: "x", status: "ACTIVE" },
        ],
      });
      organizationIds.push(organizationId);
      await prisma.organization.create({
        data: { id: organizationId, name: "Evaluation fixture", proposedByUserId: actor.userId },
      });
      const profile = await prisma.studentProfile.create({
        data: { userId: studentId, registrationDepartmentCode: "TST", registrationNumber },
      });
      studentProfileIds.push(profile.id);
      const supervisorProfile = await prisma.organizationSupervisorProfile.create({
        data: { userId: supervisorId, organizationId },
      });
      organizationSupervisorProfileIds.push(supervisorProfile.id);
      const application = await prisma.attachmentApplication.create({
        data: {
          studentId: profile.id,
          organizationId,
          createdById: studentId,
          status: "DRAFT",
        },
      });
      applicationIds.push(application.id);
      const attachment = await prisma.attachment.create({
        data: {
          applicationId: application.id,
          studentId: profile.id,
          organizationId,
          organizationSupervisorId: supervisorProfile.id,
          startDate: new Date("2099-01-01T00:00:00.000Z"),
          endDate: new Date("2099-03-01T00:00:00.000Z"),
          reportingPeriodLengthDays: 7,
        },
      });
      attachmentIds.push(attachment.id);
      const evaluation = await prisma.industryEvaluation.create({
        data: { attachmentId: attachment.id, submittedByUserId: actor.userId },
      });
      industryEvaluationIds.push(evaluation.id);
      await prisma.industryEvaluationRating.create({
        data: { industryEvaluationId: evaluation.id, criterionId: savedCriterion.id, rating: 90 },
      });

      await expect(
        service.replaceActiveSet(actor, "INDUSTRY", makeSet(criterionCode, "Changed name")),
      ).rejects.toMatchObject({ status: 409 });
      expect(await prisma.evaluationCriterion.findUniqueOrThrow({ where: { id: savedCriterion.id } })).toMatchObject({
        name: "Original name",
      });
    });

    it("seeds idempotently and refuses to overwrite a criterion with changed values", async () => {
      const industryCode = `IND_${run}_SEED`;
      const finalCode = `FIN_${run}_SEED`;
      criterionCodes.add(industryCode);
      criterionCodes.add(finalCode);
      const criteria: readonly SeedCriterion[] = [
        { code: industryCode, name: "Seed industry", weight: "100.00", evaluationType: "INDUSTRY" },
        { code: finalCode, name: "Seed final", weight: "100.00", evaluationType: "FINAL" },
      ];
      const runTx = prismaTxRunner(prisma, { timeout: 30_000 });

      expect(await seedEvaluationCriteria(runTx, { commit: true, criteria })).toEqual({
        created: [industryCode, finalCode],
        unchanged: [],
      });
      expect(await seedEvaluationCriteria(runTx, { commit: true, criteria })).toEqual({
        created: [],
        unchanged: [industryCode, finalCode],
      });
      await prisma.evaluationCriterion.update({ where: { code: industryCode }, data: { name: "Manual change" } });
      await expect(seedEvaluationCriteria(runTx, { commit: true, criteria })).rejects.toThrow(/refusing to overwrite/);
      expect(await prisma.evaluationCriterion.findUnique({ where: { code: industryCode } })).toMatchObject({
        name: "Manual change",
      });
    });

    it("rolls back a dry run and rolls back seeded rows when active totals are already invalid", async () => {
      const industryCode = `IND_${run}_DRY`;
      const finalCode = `FIN_${run}_DRY`;
      const extraCode = `IND_${run}_EXTRA`;
      [industryCode, finalCode, extraCode].forEach((code) => criterionCodes.add(code));
      const criteria: readonly SeedCriterion[] = [
        { code: industryCode, name: "Dry run industry", weight: "100.00", evaluationType: "INDUSTRY" },
        { code: finalCode, name: "Dry run final", weight: "100.00", evaluationType: "FINAL" },
      ];
      const runTx = prismaTxRunner(prisma, { timeout: 30_000 });

      await expect(seedEvaluationCriteria(runTx, { commit: false, criteria })).rejects.toBeInstanceOf(DryRunRollback);
      expect(await prisma.evaluationCriterion.count({ where: { code: { in: [industryCode, finalCode] } } })).toBe(0);

      await prisma.evaluationCriterion.create({
        data: { code: extraCode, name: "Existing active criterion", weight: "1.00", evaluationType: "INDUSTRY" },
      });
      await expect(seedEvaluationCriteria(runTx, { commit: true, criteria })).rejects.toThrow(
        /Active INDUSTRY criteria total 101.00/,
      );
      expect(await prisma.evaluationCriterion.count({ where: { code: { in: [industryCode, finalCode] } } })).toBe(0);
    });
  },
);
