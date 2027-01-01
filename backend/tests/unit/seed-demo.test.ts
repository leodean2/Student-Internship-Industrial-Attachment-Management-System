import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { validateDemoSeedGuard } from "../../scripts/seed-demo.guard";
import {
  buildDemoApplicationRemovalPlan,
  removeDemoSeed,
} from "../../scripts/seed-demo.remove";

const base = {
  NODE_ENV: "test",
  DEMO_SEED_CONFIRM: "yes",
  DEMO_PASSWORD: "demo-password-123",
  DEMO_SEED_ALLOWED_DATABASES: "demo_db",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/demo_db",
};

describe("demo seed guards", () => {
  it("accepts an explicitly confirmed disposable database", () => {
    expect(validateDemoSeedGuard(base)).toBeNull();
  });
  it("rejects production and missing confirmation", () => {
    expect(validateDemoSeedGuard({ ...base, NODE_ENV: "production" })).toContain("production");
    expect(validateDemoSeedGuard({ ...base, DEMO_SEED_CONFIRM: "" })).toContain("DEMO_SEED_CONFIRM");
  });
  it("rejects missing or weak password and unlisted database", () => {
    expect(validateDemoSeedGuard({ ...base, DEMO_PASSWORD: "short" })).toContain("password policy");
    expect(validateDemoSeedGuard({ ...base, DATABASE_URL: "postgresql://user:pass@localhost:5432/prod_db" })).toContain("allow-listed");
  });
  it("refuses test_db for seeding but permits guarded removal without the demo password", () => {
    const cleanupEnv = {
      ...base,
      DEMO_SEED_ALLOWED_DATABASES: "test_db",
      DATABASE_URL: "postgresql://user:pass@localhost:5432/test_db",
      DEMO_PASSWORD: undefined,
    };
    expect(validateDemoSeedGuard({
      ...cleanupEnv,
      DEMO_PASSWORD: base.DEMO_PASSWORD,
    }, "seed")).toContain("never test_db");
    expect(validateDemoSeedGuard(cleanupEnv, "remove")).toBeNull();
    expect(validateDemoSeedGuard({ ...cleanupEnv, NODE_ENV: "production" }, "remove")).toContain("production");
    expect(validateDemoSeedGuard({ ...cleanupEnv, DEMO_SEED_CONFIRM: "" }, "remove")).toContain("DEMO_SEED_CONFIRM");
    expect(validateDemoSeedGuard({
      ...cleanupEnv,
      DEMO_SEED_ALLOWED_DATABASES: "demo_db",
    }, "remove")).toContain("allow-listed");
  });
});

describe("demo removal preflight", () => {
  it("reports an empty dry-run without issuing deletes", async () => {
    const tx = {
      user: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
      organization: { findMany: vi.fn().mockResolvedValue([]), delete: vi.fn() },
      documentTypeConfig: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
      terminationReasonCategory: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
      registrationReviewer: { deleteMany: vi.fn() },
    } as unknown as Prisma.TransactionClient;

    await expect(removeDemoSeed(tx, false)).resolves.toEqual({
      users: 0,
      roles: 0,
      profiles: 0,
      organization: 0,
      reviewer: 0,
      documentTypes: 0,
      terminationReasons: 0,
      reportingSchedule: 0,
      applications: 0,
      attachments: 0,
      documents: 0,
      documentVersions: 0,
      weeklyLogs: 0,
      weeklyLogVersions: 0,
      supervisionVisits: 0,
      terminationRecords: 0,
      industryEvaluations: 0,
      industryEvaluationRatings: 0,
      industryEvaluationVersions: 0,
      finalEvaluations: 0,
      finalEvaluationRatings: 0,
      refreshTokens: 0,
      passwordResetTokens: 0,
      emailVerificationTokens: 0,
      notifications: 0,
      auditLogs: 0,
    });
    expect(tx.user.deleteMany).not.toHaveBeenCalled();
    expect(tx.organization.delete).not.toHaveBeenCalled();
    expect(tx.documentTypeConfig.deleteMany).not.toHaveBeenCalled();
    expect(tx.terminationReasonCategory.deleteMany).not.toHaveBeenCalled();
    expect(tx.registrationReviewer.deleteMany).not.toHaveBeenCalled();
  });

  it("refuses an incomplete demo identity set before any deletion", async () => {
    const tx = {
      user: { findMany: vi.fn().mockResolvedValue([{ email: "demo.admin@example.test" }]), deleteMany: vi.fn() },
      organization: { findMany: vi.fn().mockResolvedValue([]), delete: vi.fn() },
      documentTypeConfig: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
      terminationReasonCategory: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
      registrationReviewer: { deleteMany: vi.fn() },
    } as unknown as Prisma.TransactionClient;

    await expect(removeDemoSeed(tx, true)).rejects.toThrow("demo user set is incomplete");
    expect(tx.user.deleteMany).not.toHaveBeenCalled();
    expect(tx.organization.delete).not.toHaveBeenCalled();
    expect(tx.documentTypeConfig.deleteMany).not.toHaveBeenCalled();
    expect(tx.terminationReasonCategory.deleteMany).not.toHaveBeenCalled();
    expect(tx.registrationReviewer.deleteMany).not.toHaveBeenCalled();
  });

  it("plans the demo student's application and owned dependent rows for deletion", () => {
    const application = {
      id: "app-demo",
      studentId: "student-profile-demo",
      organizationId: "org-demo",
      createdById: "user-demo",
      reviewedById: null,
      cancelledById: null,
      claimedBySupervisorId: null,
      documents: [{
        id: "app-doc",
        attachmentApplicationId: "app-demo",
        attachmentId: null,
        versions: [{ id: "app-doc-version", uploadedByUserId: "user-demo" }],
      }],
      attachment: {
        id: "attachment-demo",
        applicationId: "app-demo",
        studentId: "student-profile-demo",
        organizationId: "org-demo",
        organizationSupervisorId: "org-profile-demo",
        universitySupervisorId: null,
        documents: [{
          id: "attachment-doc",
          attachmentApplicationId: null,
          attachmentId: "attachment-demo",
          versions: [{ id: "attachment-doc-version", uploadedByUserId: "user-demo" }],
        }],
        weeklyLogs: [{ id: "weekly-log", versions: [{ id: "weekly-log-version" }] }],
        supervisionVisits: [],
        terminationRecord: null,
        industryEvaluation: null,
        finalEvaluations: [],
      },
    } as unknown as Parameters<typeof buildDemoApplicationRemovalPlan>[0][number];

    const plan = buildDemoApplicationRemovalPlan([application], {
      demoStudentIds: new Set(["student-profile-demo"]),
      demoUserIds: new Set(["user-demo"]),
      organizationSupervisorOrganizationById: new Map([["org-profile-demo", "org-demo"]]),
      universitySupervisorProfileId: null,
    });

    expect(plan.applications.map(({ id }) => id)).toEqual(["app-demo"]);
    expect(plan.attachments.map(({ id }) => id)).toEqual(["attachment-demo"]);
    expect(plan.documents.map(({ id }) => id)).toEqual(["app-doc", "attachment-doc"]);
    expect(plan.documentVersions.map(({ id }) => id)).toEqual(["app-doc-version", "attachment-doc-version"]);
    expect(plan.weeklyLogs.map(({ id }) => id)).toEqual(["weekly-log"]);
    expect(plan.weeklyLogVersions.map(({ id }) => id)).toEqual(["weekly-log-version"]);
  });

  it("rejects an application whose creator is outside the demo identities", () => {
    const application = {
      id: "app-demo",
      studentId: "student-profile-demo",
      organizationId: "org-demo",
      createdById: "real-user",
      reviewedById: null,
      cancelledById: null,
      claimedBySupervisorId: null,
      documents: [],
      attachment: null,
    } as unknown as Parameters<typeof buildDemoApplicationRemovalPlan>[0][number];

    expect(() => buildDemoApplicationRemovalPlan([application], {
      demoStudentIds: new Set(["student-profile-demo"]),
      demoUserIds: new Set(["demo-user"]),
      organizationSupervisorOrganizationById: new Map(),
      universitySupervisorProfileId: null,
    })).toThrow("application creator refers to a non-demo user");
  });
});
