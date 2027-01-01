import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { createPrismaClient } from "../src/infrastructure/prisma";
import { prismaTxRunner } from "../src/infrastructure/transaction";
import { hashPassword } from "../src/modules/auth/password";
import { seedEvaluationCriteria } from "../src/modules/evaluation-criterion/evaluation-criteria.seed";
import { validateDemoSeedGuard } from "./seed-demo.guard";
import { removeDemoSeed } from "./seed-demo.remove";
import { resolve } from "node:path";

config({ path: resolve(process.cwd(), ".env") });

async function ensureUser(
  db: Prisma.TransactionClient,
  email: string,
  name: string,
  passwordHash: string,
) {
  return db.user.upsert({
    where: { email },
    update: {},
    create: { id: randomUUID(), email, passwordHash, name, status: "ACTIVE", emailVerifiedAt: new Date() },
  });
}

async function main(): Promise<void> {
  const remove = process.argv.includes("--remove");
  const guardError = validateDemoSeedGuard(process.env, remove ? "remove" : "seed");
  if (guardError) throw new Error(guardError);
  const dryRun = process.argv.includes("--dry-run");
  const confirmRemove = process.argv.includes("--confirm-remove");
  if (confirmRemove && !remove) throw new Error("--confirm-remove requires --remove.");
  if (dryRun && !remove) {
    for (const email of [
      "demo.admin@example.test",
      "demo.university@example.test",
      "demo.org1@example.test",
      "demo.org2@example.test",
      "demo.student1@example.test",
      "demo.student2@example.test",
      "demo.pending@example.test",
    ]) console.log(email);
    return;
  }
  const db = createPrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  try {
    if (remove) {
      const commit = confirmRemove && !dryRun;
      await db.$transaction(async (tx) => {
        const counts = await removeDemoSeed(tx, commit);
        console.log(
          `Demo removal dry-run count: ${counts.users} users, ${counts.roles} roles, ${counts.profiles} profiles, ` +
          `${counts.organization} organization(s), ${counts.reviewer} reviewer(s), ` +
          `${counts.documentTypes} document type(s), ${counts.terminationReasons} termination reason(s), ` +
          `${counts.reportingSchedule} reporting schedule row(s), ${counts.applications} application(s), ` +
          `${counts.attachments} attachment(s), ${counts.documents} document(s)/${counts.documentVersions} version(s), ` +
          `${counts.weeklyLogs} weekly log(s)/${counts.weeklyLogVersions} version(s), ` +
          `${counts.supervisionVisits} visit(s), ${counts.terminationRecords} termination record(s), ` +
          `${counts.industryEvaluations} industry evaluation(s)/${counts.industryEvaluationRatings} rating(s)/` +
          `${counts.industryEvaluationVersions} version(s), ` +
          `${counts.finalEvaluations} final evaluation(s)/${counts.finalEvaluationRatings} rating(s), ` +
          `${counts.refreshTokens} refresh token(s), ${counts.passwordResetTokens + counts.emailVerificationTokens} account token(s), ` +
          `${counts.notifications} notification(s), ${counts.auditLogs} audit record(s).`,
        );
        if (!commit) console.log("Preview only; pass --confirm-remove to delete these rows.");
      }, { maxWait: 15_000, timeout: 60_000, isolationLevel: "Serializable" });
      if (commit) console.log("Confirmed demo rows removed.");
      return;
    }
    const passwordHash = await hashPassword(process.env.DEMO_PASSWORD!);
    await seedEvaluationCriteria(prismaTxRunner(db), { commit: true });
    await db.$transaction(async (tx) => {
      const admin = await ensureUser(tx, "demo.admin@example.test", "Demo Admin", passwordHash);
      await tx.userRole.upsert({
        where: { userId_role: { userId: admin.id, role: "ADMIN" } },
        update: {},
        create: { id: randomUUID(), userId: admin.id, role: "ADMIN" },
      });
      await tx.adminProfile.upsert({
        where: { userId: admin.id },
        update: {},
        create: { id: randomUUID(), userId: admin.id },
      });

      const university = await ensureUser(tx, "demo.university@example.test", "Demo University Supervisor", passwordHash);
      await tx.userRole.upsert({
        where: { userId_role: { userId: university.id, role: "UNIVERSITY_SUPERVISOR" } },
        update: {},
        create: { id: randomUUID(), userId: university.id, role: "UNIVERSITY_SUPERVISOR" },
      });
      await tx.universitySupervisorProfile.upsert({
        where: { userId: university.id },
        update: {},
        create: { id: randomUUID(), userId: university.id, staffId: "DEMO-UNI-1", title: "Demo Supervisor" },
      });

      let organization = await tx.organization.findFirst({ where: { name: "Demo Organization" } });
      if (!organization) {
        organization = await tx.organization.create({
          data: {
            id: randomUUID(),
            name: "Demo Organization",
            status: "ACTIVE",
            proposedByUserId: admin.id,
            approvedByUserId: admin.id,
            approvedAt: new Date(),
          },
        });
      }

      for (const [email, name] of [
        ["demo.org1@example.test", "Demo Organization Supervisor 1"],
        ["demo.org2@example.test", "Demo Organization Supervisor 2"],
      ] as const) {
        const user = await ensureUser(tx, email, name, passwordHash);
        await tx.userRole.upsert({
          where: { userId_role: { userId: user.id, role: "ORGANIZATION_SUPERVISOR" } },
          update: {},
          create: { id: randomUUID(), userId: user.id, role: "ORGANIZATION_SUPERVISOR" },
        });
        await tx.organizationSupervisorProfile.upsert({
          where: { userId_organizationId: { userId: user.id, organizationId: organization.id } },
          update: {},
          create: { id: randomUUID(), userId: user.id, organizationId: organization.id },
        });
      }

      for (const [index, email] of ["demo.student1@example.test", "demo.student2@example.test"].entries()) {
        const student = await ensureUser(tx, email, `Demo Student ${index + 1}`, passwordHash);
        await tx.userRole.upsert({
          where: { userId_role: { userId: student.id, role: "STUDENT" } },
          update: {},
          create: { id: randomUUID(), userId: student.id, role: "STUDENT" },
        });
        await tx.studentProfile.upsert({
          where: { userId: student.id },
          update: {},
          create: {
            id: randomUUID(),
            userId: student.id,
            registrationDepartmentCode: "CIT",
            registrationStatus: "CONFIRMED",
            registrationNumber: `CIT-221-29${index + 1}/2026`,
            registrationDecidedAt: new Date(),
            registrationDecidedByUserId: admin.id,
            registrationDecisionBasis: "Demo seed",
            university: "Demo University",
            faculty: "Science",
            department: "CIT",
            course: "Information Technology",
            yearOfStudy: 3,
            phone: `+25471234567${index}`,
            expectedGraduation: new Date("2027-12-01T00:00:00.000Z"),
          },
        });
      }

      const pending = await ensureUser(tx, "demo.pending@example.test", "Demo Pending Student", passwordHash);
      await tx.user.update({
        where: { id: pending.id },
        data: { status: "PENDING_VERIFICATION", emailVerifiedAt: new Date() },
      });
      await tx.userRole.upsert({
        where: { userId_role: { userId: pending.id, role: "STUDENT" } },
        update: {},
        create: { id: randomUUID(), userId: pending.id, role: "STUDENT" },
      });
      await tx.studentProfile.upsert({
        where: { userId: pending.id },
        update: {},
        create: {
          id: randomUUID(),
          userId: pending.id,
          registrationDepartmentCode: "CIT",
          registrationNumber: "CIT-221-299/2026",
          registrationStatus: "PENDING",
        },
      });

      const reviewer = await tx.registrationReviewer.findFirst({
        where: { userId: university.id, departmentCode: "CIT", revokedAt: null },
      });
      if (!reviewer) {
        await tx.registrationReviewer.create({
          data: { id: randomUUID(), userId: university.id, departmentCode: "CIT", grantedByUserId: admin.id },
        });
      }

      for (const [category, code, name, required] of [
        ["APPLICATION_SUPPORTING", "DEMO_APP", "Demo application document", true],
        ["APPLICATION_SUPPORTING", "DEMO_APP_OPTIONAL", "Demo optional application document", false],
        ["ATTACHMENT_PERIOD", "DEMO_LOG", "Demo log document", true],
        ["ATTACHMENT_PERIOD", "DEMO_PERIOD_OPTIONAL", "Demo optional period document", false],
      ] as const) {
        await tx.documentTypeConfig.upsert({
          where: { category_code: { category, code } },
          update: {},
          create: { id: randomUUID(), category, code, name, isRequired: required, createdByUserId: admin.id },
        });
      }

      await tx.terminationReasonCategory.upsert({
        where: { code: "DEMO_CLEARANCE" },
        update: {},
        create: { id: randomUUID(), code: "DEMO_CLEARANCE", name: "Demo clearance required", requiresAdminClearanceForReapplication: true, isActive: true, createdByUserId: admin.id },
      });
      await tx.terminationReasonCategory.upsert({
        where: { code: "DEMO_NO_CLEARANCE" },
        update: {},
        create: { id: randomUUID(), code: "DEMO_NO_CLEARANCE", name: "Demo no clearance", requiresAdminClearanceForReapplication: false, isActive: true, createdByUserId: admin.id },
      });
      await tx.reportingScheduleConfig.upsert({
        where: { id: 1 },
        update: {},
        create: { id: 1, periodLengthDays: 7, submissionDeadlineOffsetDays: 7, updatedByUserId: admin.id },
      });
    }, { maxWait: 15_000, timeout: 60_000 });

    const emails = [
      "demo.admin@example.test",
      "demo.university@example.test",
      "demo.org1@example.test",
      "demo.org2@example.test",
      "demo.student1@example.test",
      "demo.student2@example.test",
      "demo.pending@example.test",
    ];
    for (const email of emails) console.log(email);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Demo seed failed.");
  process.exitCode = 1;
});
