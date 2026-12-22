import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import type { AuditRepository } from "../../src/modules/audit/audit.repository";
import type { Tx } from "../../src/infrastructure/transaction";
import { InMemoryObjectStorage } from "../helpers/in-memory-object-storage";
import {
  DocumentOrphanSweepService,
  type OrphanSweepOptions,
  type OrphanSweepRepository,
} from "../../src/modules/document-orphan-sweep";

const orphanCutoff = new Date("2026-12-20T00:00:00.000Z");
const missingVersionCutoff = new Date("2026-12-20T23:00:00.000Z");
const txRunner = async <T>(fn: (tx: Tx) => Promise<T>) => fn({} as Tx);

function setup(
  options: { referenced?: string[]; missing?: string[] } = {},
  serviceOptions: OrphanSweepOptions & { confirmBucket?: string } = {},
) {
  const storage = new InMemoryObjectStorage();
  const referenced = new Set(options.referenced ?? []);
  const repo: OrphanSweepRepository = {
    startJobRun: vi.fn(async () => "job-1"),
    cutoffs: vi.fn(async () => ({ orphanCutoff, missingVersionCutoff })),
    findOldVersionStorageKeys: vi.fn(async () => options.missing ?? []),
    isStorageKeyReferenced: vi.fn(async (_tx, key) => referenced.has(key)),
    finishJobRun: vi.fn(async () => undefined),
  };
  const auditRecords: Parameters<AuditRepository["record"]>[1][] = [];
  const audit: Pick<AuditRepository, "record"> = {
    record: async (_tx, event) => {
      auditRecords.push(event);
    },
  };
  const service = new DocumentOrphanSweepService({
    repo,
    storage,
    audit,
    runTx: txRunner,
    bucketName: "test-bucket",
    confirmBucket: serviceOptions.confirmBucket ?? "test-bucket",
    options: serviceOptions,
    logger: pino({ enabled: false }),
  });
  return { storage, repo, auditRecords, service };
}

describe("DocumentOrphanSweepService", () => {
  it("defaults to preview behavior and only considers objects older than 24 hours", async () => {
    const { storage, repo, service } = setup({
      referenced: ["documents/referenced"],
      missing: ["documents/missing-old"],
    });
    storage.objects.set("documents/orphan", {
      body: Buffer.from("orphan"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() - 1),
    });
    storage.objects.set("documents/referenced", {
      body: Buffer.from("referenced"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() - 1),
    });
    storage.objects.set("documents/fresh", {
      body: Buffer.from("fresh"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() + 1),
    });
    storage.objects.set("other/not-a-document", {
      body: Buffer.from("other"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() - 1),
    });

    const result = await service.preview();
    expect(result).toMatchObject({
      mode: "DRY_RUN",
      listedObjects: 3,
      oldUnreferencedObjects: 1,
      orphansRemaining: 1,
      deletedObjects: 0,
      missingOldVersionObjects: 1,
    });
    expect(storage.objects.has("documents/orphan")).toBe(true);
    expect(repo.startJobRun).not.toHaveBeenCalled();
  });

  it("rechecks references before deleting and records count-only audit with the job run", async () => {
    const { storage, repo, auditRecords, service } = setup({
      referenced: ["documents/now-referenced"],
      missing: ["documents/missing-old"],
    });
    storage.objects.set("documents/orphan", {
      body: Buffer.from("private bytes"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() - 1),
    });
    storage.objects.set("documents/now-referenced", {
      body: Buffer.from("referenced bytes"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() - 1),
    });
    storage.objects.set("documents/fresh", {
      body: Buffer.from("fresh bytes"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() + 1),
    });

    const result = await service.execute();
    expect(result).toMatchObject({
      mode: "EXECUTE",
      listedObjects: 3,
      oldUnreferencedObjects: 1,
      orphansRemaining: 0,
      deletedObjects: 1,
      missingOldVersionObjects: 1,
      itemsFailed: 0,
      jobRunId: "job-1",
      status: "SUCCESS",
    });
    expect(repo.isStorageKeyReferenced).toHaveBeenCalledWith(expect.anything(), "documents/orphan");
    expect(repo.isStorageKeyReferenced).toHaveBeenCalledWith(expect.anything(), "documents/now-referenced");
    expect(storage.objects.has("documents/orphan")).toBe(false);
    expect(storage.objects.has("documents/now-referenced")).toBe(true);
    expect(storage.objects.has("documents/fresh")).toBe(true);
    expect(repo.finishJobRun).toHaveBeenCalledWith(expect.anything(), "job-1", {
      itemsProcessed: 4,
      itemsFailed: 0,
      status: "SUCCESS",
    });
    expect(auditRecords).toHaveLength(1);
    expect(auditRecords[0]).toMatchObject({
      action: "DOCUMENT_ORPHAN_SWEEP",
      targetId: "job-1",
      metadata: {
        listedObjects: 3,
        oldUnreferencedObjects: 1,
        deletedObjects: 1,
        missingOldVersionObjects: 1,
        itemsFailed: 0,
      },
    });
    expect(JSON.stringify(auditRecords)).not.toContain("private bytes");
    expect(JSON.stringify(auditRecords)).not.toContain("documents/orphan");
  });

  it("reports deletion failures and finalizes the run as failed", async () => {
    const { storage, repo, service } = setup();
    storage.failDelete = true;
    storage.objects.set("documents/orphan", {
      body: Buffer.from("bytes"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() - 1),
    });

    const result = await service.execute();
    expect(result).toMatchObject({ oldUnreferencedObjects: 1, deletedObjects: 0, itemsFailed: 1, status: "FAILED" });
    expect(repo.finishJobRun).toHaveBeenCalledWith(expect.anything(), "job-1", {
      itemsProcessed: 1,
      itemsFailed: 1,
      status: "FAILED",
    });
  });

  it("requires the configured bucket confirmation before starting an execute run", async () => {
    const { storage, repo, service } = setup({}, { confirmBucket: "another-bucket" });
    storage.objects.set("documents/orphan", {
      body: Buffer.from("bytes"),
      contentType: "application/pdf",
      lastModified: new Date(orphanCutoff.getTime() - 1),
    });

    await expect(service.execute()).rejects.toThrow("requires confirmation");

    expect(repo.startJobRun).not.toHaveBeenCalled();
    expect(storage.objects.has("documents/orphan")).toBe(true);
  });

  it("deletes the oldest orphans first up to the configured cap and reports the remainder", async () => {
    const { storage, service } = setup({}, { maxDeletes: 1 });
    for (const key of ["documents/oldest", "documents/next", "documents/newest"]) {
      await storage.put(key, Buffer.from(key), { contentType: "application/pdf" });
    }
    storage.setLastModified("documents/oldest", new Date(orphanCutoff.getTime() - 3000));
    storage.setLastModified("documents/next", new Date(orphanCutoff.getTime() - 2000));
    storage.setLastModified("documents/newest", new Date(orphanCutoff.getTime() - 1000));

    const result = await service.execute();

    expect(storage.objects.has("documents/oldest")).toBe(false);
    expect(storage.objects.has("documents/next")).toBe(true);
    expect(storage.objects.has("documents/newest")).toBe(true);
    expect(result).toMatchObject({
      oldUnreferencedObjects: 3,
      deletedObjects: 1,
      orphansRemaining: 2,
    });
  });

  it("passes the scoped prefix and age thresholds to storage and repository", async () => {
    const prefix = "documents-livetest-run/";
    const minOrphanAgeMs = 0;
    const minMissingAgeMs = 0;
    const { storage, repo, service } = setup(
      { missing: [`${prefix}missing-old`] },
      { prefix, minOrphanAgeMs, minMissingAgeMs },
    );
    const listSpy = vi.spyOn(storage, "list");

    await service.preview();

    expect(listSpy).toHaveBeenCalledWith(prefix);
    expect(repo.cutoffs).toHaveBeenCalledWith(expect.anything(), minOrphanAgeMs, minMissingAgeMs);
    expect(repo.findOldVersionStorageKeys).toHaveBeenCalledWith(
      expect.anything(),
      missingVersionCutoff,
      prefix,
    );
  });

  it("continues after one per-key deletion failure", async () => {
    const { storage, service } = setup();
    const failedKey = "documents/private-failed-key";
    await storage.put(failedKey, Buffer.from("bytes"), { contentType: "application/pdf" });
    await storage.put("documents/deletable", Buffer.from("bytes"), { contentType: "application/pdf" });
    storage.setLastModified(failedKey, new Date(orphanCutoff.getTime() - 2000));
    storage.setLastModified("documents/deletable", new Date(orphanCutoff.getTime() - 1000));
    storage.failDeleteKeys.add(failedKey);

    const result = await service.execute();

    expect(storage.objects.has(failedKey)).toBe(true);
    expect(storage.objects.has("documents/deletable")).toBe(false);
    expect(result).toMatchObject({
      oldUnreferencedObjects: 2,
      deletedObjects: 1,
      orphansRemaining: 1,
      itemsFailed: 1,
    });
  });

  it("rejects unsafe prefixes and negative ages", () => {
    expect(() => setup({}, { prefix: "/" })).toThrow("scoped documents/");
    expect(() => setup({}, { prefix: "documents/../" })).toThrow("scoped documents/");
    expect(() => setup({}, { minOrphanAgeMs: -1 })).toThrow("non-negative");
    expect(() => setup({}, { minMissingAgeMs: -1 })).toThrow("non-negative");
    expect(() => setup({}, { maxDeletes: 0 })).toThrow("positive integer");
  });
});
