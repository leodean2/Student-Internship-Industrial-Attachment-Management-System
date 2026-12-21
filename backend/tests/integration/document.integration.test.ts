import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTxRunner } from "../../src/infrastructure/transaction";
import { PrismaAuditRepository, type AuditRepository } from "../../src/modules/audit/audit.repository";
import type { ActorContext } from "../../src/modules/auth/actor-context";
import { PrismaDocumentAccessRepository } from "../../src/modules/document/document-access.repository";
import { DocumentAccessService } from "../../src/modules/document/document-access.service";
import { validateUpload } from "../../src/modules/document/document.file-validation";
import { PrismaDocumentRepository, type DocumentParent } from "../../src/modules/document/document.repository";
import { DocumentService } from "../../src/modules/document/document.service";
import { InMemoryObjectStorage } from "../helpers/in-memory-object-storage";

const connectionString = process.env.TEST_DATABASE_URL;
const enabled = process.env.RUN_DOCUMENT_INTEGRATION === "true";
const disposable = process.env.OUTBOX_TEST_DB_DISPOSABLE === "true";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const applicationName = `document-${run}`;

const failingAudit: Pick<AuditRepository, "record"> = {
  record: async () => {
    throw new Error("injected audit failure");
  },
};

const pdf = (text = "a") =>
  validateUpload({
    buffer: Buffer.from(`%PDF-1.7\n${text}`),
    mimeType: "application/pdf",
    filename: `${text}.pdf`,
  });

async function readAll(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString();
}

describe.skipIf(!connectionString || !enabled || !disposable)("documents on PostgreSQL", () => {
  let prisma: PrismaClient;
  let storage: InMemoryObjectStorage;
  let adminId: string;
  let organizationId: string;
  let orgProfileId: string;
  let orgUserId: string;
  let appType: { id: string; code: string };
  let attType: { id: string; code: string };
  const userIds: string[] = [];
  const studentIds: string[] = [];
  const uniIds: string[] = [];
  const applicationIds: string[] = [];
  const attachmentIds: string[] = [];
  const typeIds: string[] = [];

  const runTx = () => prismaTxRunner(prisma, { maxWait: 60_000, timeout: 120_000 });
  const audit = () => new PrismaAuditRepository();
  const docs = (repo = new PrismaDocumentRepository(), log: Pick<AuditRepository, "record"> = audit()) =>
    new DocumentService({ repo, storage, audit: log, runTx: runTx() });
  const access = () =>
    new DocumentAccessService({
      repo: new PrismaDocumentAccessRepository(),
      storage,
      audit: audit(),
      runTx: runTx(),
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
        email: `document-${run}-${label}-${id}@example.test`,
        passwordHash: "integration-hash",
        name: `Document ${label}`,
        status: "ACTIVE",
      },
    });
    return id;
  }

  async function createFixture() {
    const uniUserId = await createUser("university");
    const uniProfileId = randomUUID();
    uniIds.push(uniProfileId);
    await prisma.universitySupervisorProfile.create({ data: { id: uniProfileId, userId: uniUserId } });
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
    const acceptedApplicationId = randomUUID();
    const attachmentId = randomUUID();
    const draftApplicationId = randomUUID();
    applicationIds.push(acceptedApplicationId, draftApplicationId);
    attachmentIds.push(attachmentId);
    await prisma.attachmentApplication.create({
      data: {
        id: acceptedApplicationId,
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
        id: attachmentId,
        applicationId: acceptedApplicationId,
        studentId,
        organizationId,
        organizationSupervisorId: orgProfileId,
        universitySupervisorId: uniProfileId,
        status: "ACTIVE",
        startDate: new Date(today.getTime() - 30 * 86_400_000),
        endDate: new Date(today.getTime() + 60 * 86_400_000),
        reportingPeriodLengthDays: 7,
      },
    });
    await prisma.attachmentApplication.create({
      data: { id: draftApplicationId, studentId, organizationId, createdById: studentUserId, status: "DRAFT" },
    });
    return {
      attachmentId,
      draftApplicationId,
      studentUserId,
      attachment: { kind: "attachment", id: attachmentId } as DocumentParent,
      application: { kind: "application", id: draftApplicationId } as DocumentParent,
      student: actor(studentUserId, "STUDENT", { student: studentId }),
      uni: actor(uniUserId, "UNIVERSITY_SUPERVISOR", { universitySupervisor: uniProfileId }),
      org: actor(orgUserId, "ORGANIZATION_SUPERVISOR", {
        organizationSupervisor: [{ profileId: orgProfileId, organizationId }],
      }),
      admin: actor(adminId, "ADMIN"),
    };
  }

  type Fixture = Awaited<ReturnType<typeof createFixture>>;

  const uploadAttachment = (f: Fixture, text = "a") =>
    docs().upload(f.student, f.attachment, { documentTypeId: attType.id, file: pdf(text) });
  const uploadApplication = (f: Fixture, text = "a") =>
    docs().upload(f.student, f.application, { documentTypeId: appType.id, file: pdf(text) });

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

  async function cleanup() {
    if (!prisma) return;
    const documents = await prisma.document.findMany({
      where: { OR: [{ attachmentId: { in: attachmentIds } }, { attachmentApplicationId: { in: applicationIds } }] },
      select: { id: true },
    });
    const documentIds = documents.map((document) => document.id);
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { targetId: { in: [...documentIds, ...attachmentIds, ...applicationIds] } },
          { actorUserId: { in: userIds } },
        ],
      },
    });
    await prisma.documentVersion.deleteMany({ where: { documentId: { in: documentIds } } });
    await prisma.document.deleteMany({ where: { id: { in: documentIds } } });
    await prisma.documentTypeConfig.deleteMany({ where: { id: { in: typeIds.splice(0) } } });
    await prisma.attachment.deleteMany({ where: { id: { in: attachmentIds.splice(0) } } });
    await prisma.attachmentApplication.deleteMany({ where: { id: { in: applicationIds.splice(0) } } });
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
  }, 60_000);

  beforeEach(async () => {
    await cleanup();
    storage = new InMemoryObjectStorage();
    adminId = await createUser("admin");
    organizationId = randomUUID();
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: `Document ${run}`,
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
    const makeType = async (category: "APPLICATION_SUPPORTING" | "ATTACHMENT_PERIOD", suffix: string) => {
      const row = await prisma.documentTypeConfig.create({
        data: { category, code: `IT_${suffix}_${run}`, name: `Integration ${suffix}`, isRequired: true },
      });
      typeIds.push(row.id);
      return { id: row.id, code: row.code };
    };
    appType = await makeType("APPLICATION_SUPPORTING", "APP");
    attType = await makeType("ATTACHMENT_PERIOD", "ATT");
  }, 60_000);

  afterAll(async () => {
    if (!prisma) return;
    await cleanup();
    await prisma.$disconnect();
  }, 60_000);

  it("stores versions under opaque keys, retires the previous one and audits without file details", async () => {
    const f = await createFixture();
    const first = await uploadAttachment(f, "one");
    const second = await uploadAttachment(f, "two");
    expect(second.id).toBe(first.id);

    const versions = await prisma.documentVersion.findMany({
      where: { documentId: first.id },
      orderBy: { versionNumber: "asc" },
    });
    expect(versions.map((version) => [version.versionNumber, version.isCurrent])).toEqual([[1, false], [2, true]]);
    expect(versions.every((version) => /^documents\/[0-9a-f-]{36}$/.test(version.storageKey))).toBe(true);
    expect([...storage.objects.keys()].sort()).toEqual(versions.map((version) => version.storageKey).sort());

    const events = await prisma.auditLog.findMany({ where: { targetId: first.id, action: "DOCUMENT_UPLOADED" } });
    expect(events).toHaveLength(2);
    const text = JSON.stringify(events.map((event) => event.metadata));
    expect(text).not.toContain("one.pdf");
    expect(text).not.toContain(versions[0]!.sha256);
    expect(text).not.toContain(versions[0]!.storageKey);
  });

  it("creates one document and two ordered versions for concurrent first uploads", async () => {
    const f = await createFixture();
    const results = await Promise.allSettled([uploadAttachment(f, "a"), uploadAttachment(f, "b")]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await prisma.document.count({ where: { attachmentId: f.attachmentId, documentTypeId: attType.id } })).toBe(1);
    const versions = await prisma.documentVersion.findMany({
      where: { document: { attachmentId: f.attachmentId } },
      orderBy: { versionNumber: "asc" },
    });
    expect(versions.map((version) => version.versionNumber)).toEqual([1, 2]);
    expect(versions.filter((version) => version.isCurrent)).toHaveLength(1);
  });

  it("rolls everything back and removes stored bytes when the audit write fails", async () => {
    const f = await createFixture();
    await expect(
      docs(new PrismaDocumentRepository(), failingAudit).upload(f.student, f.attachment, {
        documentTypeId: attType.id,
        file: pdf("x"),
      }),
    ).rejects.toThrow("injected audit failure");
    expect(await prisma.document.count({ where: { attachmentId: f.attachmentId } })).toBe(0);
    expect(await prisma.documentVersion.count({ where: { document: { attachmentId: f.attachmentId } } })).toBe(0);
    expect(storage.objects.size).toBe(0);
  });

  it("holds the parent row FOR SHARE while an upload is in progress", async () => {
    const f = await createFixture();
    let signal!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => { signal = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    class PausingRepository extends PrismaDocumentRepository {
      override async lockParentForShare(tx: Parameters<PrismaDocumentRepository["lockParentForShare"]>[0], parent: DocumentParent) {
        const row = await super.lockParentForShare(tx, parent);
        signal();
        await gate;
        return row;
      }
    }
    const upload = docs(new PausingRepository()).upload(f.student, f.application, {
      documentTypeId: appType.id,
      file: pdf("lock"),
    });
    await Promise.race([locked, upload]);
    const write = prisma.$executeRaw`
      UPDATE attachment_applications
         SET "updatedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
       WHERE "id" = ${f.draftApplicationId}`;
    write.catch(() => undefined);
    try {
      await waitForLockWait();
    } finally {
      release();
    }
    await Promise.all([upload, write]);
    expect(await prisma.documentVersion.count({ where: { document: { attachmentApplicationId: f.draftApplicationId } } })).toBe(1);
  });

  it("refuses uploads outside allowed windows without storing bytes", async () => {
    const f = await createFixture();
    await prisma.attachmentApplication.update({
      where: { id: f.draftApplicationId },
      data: { status: "APPROVED", reviewedById: adminId, reviewedAt: new Date() },
    });
    await expect(uploadApplication(f)).rejects.toThrow(/cannot be uploaded/);
    await prisma.attachment.update({ where: { id: f.attachmentId }, data: { status: "ENDED_EARLY" } });
    await expect(uploadAttachment(f)).rejects.toThrow(/cannot be uploaded/);
    expect(storage.objects.size).toBe(0);
  });

  it("enforces document version immutability and forbids reviving a retired version", async () => {
    const f = await createFixture();
    const uploaded = await uploadAttachment(f);
    const version = await prisma.documentVersion.findFirstOrThrow({ where: { documentId: uploaded.id } });

    await expect(prisma.$executeRaw`UPDATE document_versions SET "sha256" = 'changed' WHERE "id" = ${version.id}`)
      .rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`UPDATE document_versions SET "storageKey" = 'documents/other' WHERE "id" = ${version.id}`,
    ).rejects.toThrow(/immutable/);
    await prisma.$executeRaw`UPDATE document_versions SET "isCurrent" = false WHERE "id" = ${version.id}`;
    await expect(prisma.$executeRaw`UPDATE document_versions SET "isCurrent" = true WHERE "id" = ${version.id}`)
      .rejects.toThrow(/immutable/);
  });

  it("enforces parent checks, positive sizes and uniqueness indexes", async () => {
    const f = await createFixture();
    const uploaded = await uploadAttachment(f);
    const insertDocument = (attachment: string | null, application: string | null) =>
      prisma.$executeRaw`
        INSERT INTO documents ("id", "attachmentId", "attachmentApplicationId", "documentTypeId")
        VALUES (gen_random_uuid()::text, ${attachment}, ${application}, ${attType.id})`;
    await expect(insertDocument(f.attachmentId, null)).rejects.toThrow();
    await expect(insertDocument(null, null)).rejects.toThrow(/ck_document_exactly_one_parent/);
    await expect(insertDocument(f.attachmentId, f.draftApplicationId)).rejects.toThrow(/ck_document_exactly_one_parent/);

    const insertVersion = (versionNumber: number, size: number, current: boolean) =>
      prisma.$executeRaw`
        INSERT INTO document_versions
          ("id", "documentId", "versionNumber", "storageKey", "originalFilename", "mimeType", "sizeBytes",
           "sha256", "uploadedByUserId", "isCurrent")
        VALUES (gen_random_uuid()::text, ${uploaded.id}, ${versionNumber}, ${`documents/${randomUUID()}`},
                'f.pdf', 'application/pdf', ${size}, 'h', ${f.studentUserId}, ${current})`;
    await expect(insertVersion(99, 5, true)).rejects.toThrow(/uq_document_version_one_current/);
    await expect(insertVersion(98, 0, false)).rejects.toThrow(/ck_document_version_size_positive/);
  });

  it("applies the read matrix to real data and audits only Admin reads", async () => {
    const f = await createFixture();
    const attachmentDoc = await uploadAttachment(f, "attachment-file");
    await uploadApplication(f, "application-file");
    const other = await createFixture();

    await expect(access().list(other.student, f.attachment)).rejects.toThrow(/not found/i);
    await expect(access().list(f.uni, f.attachment)).resolves.toHaveLength(1);
    await expect(access().list(f.uni, f.application)).rejects.toThrow(/not found/i);
    await expect(access().list(other.uni, f.attachment)).rejects.toThrow(/not found/i);
    await expect(access().list(f.org, f.attachment)).resolves.toHaveLength(1);
    await expect(access().list(f.org, f.application)).rejects.toThrow(/not found/i);

    await prisma.attachmentApplication.update({
      where: { id: f.draftApplicationId },
      data: {
        status: "CLAIMED",
        reviewedById: adminId,
        reviewedAt: new Date(),
        claimedBySupervisorId: orgProfileId,
        claimedAt: new Date(),
      },
    });
    await expect(access().list(f.org, f.application)).resolves.toHaveLength(1);
    await prisma.attachmentApplication.update({
      where: { id: f.draftApplicationId },
      data: { status: "APPROVED", claimedBySupervisorId: null, claimedAt: null },
    });
    await expect(access().list(f.org, f.application)).rejects.toThrow(/not found/i);

    const download = await access().download(f.student, attachmentDoc.id);
    expect(await readAll(download.stream)).toBe("%PDF-1.7\nattachment-file");
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "DOCUMENT_ADMIN" } } })).toBe(0);

    await access().list(f.admin, f.attachment);
    const adminDownload = await access().download(f.admin, attachmentDoc.id);
    expect(await readAll(adminDownload.stream)).toBe("%PDF-1.7\nattachment-file");
    expect(await prisma.auditLog.count({ where: { action: "DOCUMENT_ADMIN_LIST", targetId: f.attachmentId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "DOCUMENT_ADMIN_READ", targetId: attachmentDoc.id } })).toBe(1);

    storage.objects.clear();
    await expect(access().download(f.student, attachmentDoc.id)).rejects.toThrow(/not available/);
  });

  it("builds an advisory checklist without auditing Admin access", async () => {
    const f = await createFixture();
    const item = async (who: ActorContext) =>
      (await access().checklist(who, f.attachment)).items.find((entry) => entry.code === attType.code)!;
    expect(await item(f.student)).toMatchObject({ isRequired: true, uploaded: false, versionNumber: null });
    await uploadAttachment(f);
    await uploadAttachment(f, "second");
    expect(await item(f.student)).toMatchObject({ uploaded: true, versionNumber: 2 });
    expect(await item(f.admin)).toMatchObject({ uploaded: true });
    expect(await prisma.auditLog.count({ where: { action: { startsWith: "DOCUMENT_ADMIN" } } })).toBe(0);
  });
}, 180_000);
