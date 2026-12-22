import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../src/infrastructure/logger";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository } from "../../src/modules/audit/audit.repository";
import { DOCUMENT_ORPHAN_SWEEP_JOB_NAME } from "../../src/modules/document-orphan-sweep/orphan-sweep.job-name";
import { PrismaOrphanSweepRepository } from "../../src/modules/document-orphan-sweep/orphan-sweep.repository";
import {
  DocumentOrphanSweepService,
  type OrphanSweepOptions,
} from "../../src/modules/document-orphan-sweep/orphan-sweep.service";
import { InMemoryObjectStorage } from "../helpers/in-memory-object-storage";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_DOCUMENT_SWEEP_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const prefix = `documents-sweep-${run}/`;
const bucketName = "sweep-test-bucket";
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

describe.skipIf(!connectionString || !enabled || !disposable)(
  "document orphan sweep on PostgreSQL",
  () => {
    let prisma: PrismaClient;
    let storage: InMemoryObjectStorage;
    let documentId: string;
    let studentUserId: string;
    let versionCounter: number;
    const userIds: string[] = [];
    const jobRunIds: string[] = [];
    const ids = { student: "", application: "", organization: "", type: "" };

    const runTx = () => prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 });
    const sweep = (
      options: OrphanSweepOptions = {},
      confirmBucket: string | undefined = bucketName,
    ) =>
      new DocumentOrphanSweepService({
        repo: new PrismaOrphanSweepRepository(),
        storage,
        audit: new PrismaAuditRepository(),
        runTx: runTx(),
        bucketName,
        confirmBucket,
        options: { prefix, ...options },
        logger: createLogger("silent"),
      });
    const sweepRuns = () => prisma.jobRun.count({ where: { jobName: DOCUMENT_ORPHAN_SWEEP_JOB_NAME } });
    const newKey = () => `${prefix}${randomUUID()}`;

    async function putObject(key: string, ageHours: number) {
      await storage.put(key, Buffer.from("x"), { contentType: "application/pdf" });
      if (ageHours > 0) storage.setLastModified(key, hoursAgo(ageHours));
    }

    async function addVersion(storageKey: string, isCurrent = false) {
      versionCounter += 1;
      await prisma.documentVersion.create({
        data: {
          documentId,
          versionNumber: versionCounter,
          storageKey,
          originalFilename: "f.pdf",
          mimeType: "application/pdf",
          sizeBytes: 5n,
          sha256: "h",
          uploadedByUserId: studentUserId,
          isCurrent,
        },
      });
    }

    async function createUser(label: string) {
      const id = randomUUID();
      userIds.push(id);
      await prisma.user.create({
        data: {
          id,
          email: `sweep-${run}-${label}-${id}@example.test`,
          passwordHash: "integration-hash",
          name: `Sweep ${label}`,
          status: "ACTIVE",
        },
      });
      return id;
    }

    async function cleanup() {
      if (!prisma) return;
      const documents = ids.application
        ? await prisma.document.findMany({
            where: { attachmentApplicationId: ids.application },
            select: { id: true },
          })
        : [];
      const documentIds = documents.map((document) => document.id);
      await prisma.auditLog.deleteMany({
        where: { OR: [{ targetId: { in: jobRunIds } }, { actorUserId: { in: userIds } }] },
      });
      await prisma.jobRun.deleteMany({ where: { id: { in: jobRunIds.splice(0) } } });
      await prisma.documentVersion.deleteMany({ where: { documentId: { in: documentIds } } });
      await prisma.document.deleteMany({ where: { id: { in: documentIds } } });
      if (ids.type) await prisma.documentTypeConfig.deleteMany({ where: { id: ids.type } });
      if (ids.application) await prisma.attachmentApplication.deleteMany({ where: { id: ids.application } });
      if (ids.student) await prisma.studentProfile.deleteMany({ where: { id: ids.student } });
      await prisma.organization.deleteMany({ where: { proposedByUserId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
      Object.assign(ids, { student: "", application: "", organization: "", type: "" });
    }

    beforeAll(async () => {
      if (!connectionString) return;
      if (process.env.NEON_BRANCH !== "test") throw new Error("Refusing unless NEON_BRANCH=test.");
      const target = new URL(connectionString);
      if (decodeURIComponent(target.pathname.slice(1)) !== "test_db" || target.hostname.includes("-pooler")) {
        throw new Error("Refusing to run outside direct test_db.");
      }
      target.searchParams.set("application_name", `document-sweep-${run}`);
      prisma = new PrismaClient({
        adapter: new PrismaPg({
          connectionString: target.toString(),
          max: 6,
          maxLifetimeSeconds: 240,
          idleTimeoutMillis: 30_000,
        }),
      });
      await prisma.$connect();
    }, 60_000);

    beforeEach(async () => {
      await cleanup();
      storage = new InMemoryObjectStorage();
      versionCounter = 0;
      const adminId = await createUser("admin");
      studentUserId = await createUser("student");
      ids.organization = randomUUID();
      await prisma.organization.create({
        data: {
          id: ids.organization,
          name: `Sweep ${run}`,
          status: "ACTIVE",
          proposedByUserId: adminId,
          approvedByUserId: adminId,
          approvedAt: new Date(),
        },
      });
      ids.student = randomUUID();
      await prisma.studentProfile.create({
        data: {
          id: ids.student,
          userId: studentUserId,
          registrationDepartmentCode: "CIT",
          registrationNumber: `CIT-${run}-${randomUUID().slice(0, 8).toUpperCase()}`,
        },
      });
      ids.application = randomUUID();
      await prisma.attachmentApplication.create({
        data: {
          id: ids.application,
          studentId: ids.student,
          organizationId: ids.organization,
          createdById: studentUserId,
          status: "DRAFT",
        },
      });
      const type = await prisma.documentTypeConfig.create({
        data: {
          category: "APPLICATION_SUPPORTING",
          code: `SWEEP_${run}`,
          name: "Sweep",
          isRequired: false,
        },
      });
      ids.type = type.id;
      documentId = (
        await prisma.document.create({
          data: { attachmentApplicationId: ids.application, documentTypeId: ids.type },
        })
      ).id;
    }, 60_000);

    afterAll(async () => {
      if (!prisma) return;
      await cleanup();
      await prisma.$disconnect();
    }, 60_000);

    it("changes nothing and writes no job run in dry-run mode", async () => {
      const orphanA = newKey();
      const orphanB = newKey();
      await putObject(orphanA, 48);
      await putObject(orphanB, 72);
      const before = await sweepRuns();

      const result = await sweep().preview();

      expect(result).toMatchObject({
        mode: "DRY_RUN",
        listedObjects: 2,
        oldUnreferencedObjects: 2,
        deletedObjects: 0,
      });
      expect(storage.objects.has(orphanA) && storage.objects.has(orphanB)).toBe(true);
      expect(await sweepRuns()).toBe(before);
    });

    it("deletes only old unreferenced objects inside its own prefix", async () => {
      const referencedOld = newKey();
      const orphanA = newKey();
      const orphanB = newKey();
      const orphanRecent = newKey();
      const outsideOld = `documents/${randomUUID()}`;
      await putObject(referencedOld, 100);
      await addVersion(referencedOld, true);
      await putObject(orphanA, 48);
      await putObject(orphanB, 30);
      await putObject(orphanRecent, 0);
      await putObject(outsideOld, 100);

      const result = await sweep().execute();
      jobRunIds.push(result.jobRunId!);

      expect(result).toMatchObject({
        listedObjects: 4,
        oldUnreferencedObjects: 2,
        deletedObjects: 2,
        orphansRemaining: 0,
        missingOldVersionObjects: 0,
        itemsFailed: 0,
        status: "SUCCESS",
      });
      expect([...storage.objects.keys()].sort()).toEqual([referencedOld, orphanRecent, outsideOld].sort());
    });

    it("records the job run and a counts-only audit row", async () => {
      const orphan = newKey();
      await putObject(orphan, 48);
      const result = await sweep().execute();
      jobRunIds.push(result.jobRunId!);

      const job = await prisma.jobRun.findUniqueOrThrow({ where: { id: result.jobRunId! } });
      expect(job).toMatchObject({
        jobName: DOCUMENT_ORPHAN_SWEEP_JOB_NAME,
        status: "SUCCESS",
        itemsProcessed: 1,
        itemsFailed: 0,
      });
      expect(job.finishedAt).not.toBeNull();

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "DOCUMENT_ORPHAN_SWEEP", targetId: result.jobRunId! },
      });
      expect(Object.keys(audit.metadata as object).sort()).toEqual([
        "deletedObjects",
        "itemsFailed",
        "listedObjects",
        "missingOldVersionObjects",
        "oldUnreferencedObjects",
        "orphansRemaining",
      ]);
      expect(JSON.stringify(audit.metadata)).not.toContain(orphan);
    });

    it("deletes at most maxDeletes per run, oldest first", async () => {
      const orphans = [100, 90, 80, 70, 60].map((hours) => ({ key: newKey(), hours }));
      for (const orphan of orphans) await putObject(orphan.key, orphan.hours);

      const result = await sweep({ maxDeletes: 2 }).execute();
      jobRunIds.push(result.jobRunId!);

      expect(result).toMatchObject({ oldUnreferencedObjects: 5, deletedObjects: 2, orphansRemaining: 3 });
      expect([...storage.objects.keys()].sort()).toEqual(orphans.slice(2).map((orphan) => orphan.key).sort());
    });

    it("isolates one failed delete and records a partial failure", async () => {
      const [first, middle, last] = [newKey(), newKey(), newKey()];
      await putObject(first, 100);
      await putObject(middle, 90);
      await putObject(last, 80);
      storage.failDeleteKeys.add(middle);

      const result = await sweep().execute();
      jobRunIds.push(result.jobRunId!);

      expect(result).toMatchObject({
        deletedObjects: 2,
        itemsFailed: 1,
        orphansRemaining: 1,
        status: "PARTIAL_FAILURE",
      });
      expect([...storage.objects.keys()]).toEqual([middle]);
      expect(await prisma.jobRun.findUniqueOrThrow({ where: { id: result.jobRunId! } })).toMatchObject({
        status: "PARTIAL_FAILURE",
        itemsFailed: 1,
      });
    });

    it("reports old versions whose bytes are missing without touching their rows", async () => {
      const present = newKey();
      const missing = newKey();
      await putObject(present, 100);
      await addVersion(present);
      await addVersion(missing, true);

      expect((await sweep().preview()).missingOldVersionObjects).toBe(0);

      const result = await sweep({ minMissingAgeMs: 0 }).execute();
      jobRunIds.push(result.jobRunId!);

      expect(result).toMatchObject({ missingOldVersionObjects: 1, deletedObjects: 0 });
      expect(await prisma.documentVersion.count({ where: { documentId } })).toBe(2);
      expect(storage.objects.has(present)).toBe(true);
    });

    it("refuses execution without the bucket confirmation and rejects unsafe prefixes", async () => {
      const orphan = newKey();
      await putObject(orphan, 100);
      const before = await sweepRuns();

      await expect(sweep({}, "").execute()).rejects.toThrow(/confirmation/);
      await expect(sweep({}, "some-other-bucket").execute()).rejects.toThrow(/confirmation/);
      expect(await sweepRuns()).toBe(before);
      expect(storage.objects.has(orphan)).toBe(true);

      for (const bad of ["", "documents", "other/", "documents/../x/", "documents_x/"]) {
        expect(() => sweep({ prefix: bad })).toThrow(/prefix/i);
      }
    });
  },
  180_000,
);
