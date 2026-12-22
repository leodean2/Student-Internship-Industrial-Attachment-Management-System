import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "../../src/infrastructure/logger";
import type { Tx, TxRunner } from "../../src/infrastructure/transaction";
import type { AuditRepository } from "../../src/modules/audit/audit.repository";
import { R2ObjectStorage } from "../../src/modules/document/document.storage";
import type { OrphanSweepRepository } from "../../src/modules/document-orphan-sweep/orphan-sweep.repository";
import { DocumentOrphanSweepService } from "../../src/modules/document-orphan-sweep/orphan-sweep.service";

const enabled = process.env.RUN_R2_LIVE_INTEGRATION === "true";
const bucket = process.env.R2_BUCKET_NAME ?? "";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const prefix = `documents-livetest-${run}/`;
const orphanA = `${prefix}${randomUUID()}`;
const orphanB = `${prefix}${randomUUID()}`;
const referenced = `${prefix}${randomUUID()}`;

describe.skipIf(!enabled)("document sweep against the live R2 test bucket", () => {
  let storage: R2ObjectStorage | undefined;

  const repo: OrphanSweepRepository = {
    startJobRun: async () => "live-run",
    finishJobRun: async () => undefined,
    cutoffs: async (_tx, minOrphanAgeMs, minMissingAgeMs) => ({
      orphanCutoff: new Date(Date.now() - minOrphanAgeMs + 60_000),
      missingVersionCutoff: new Date(Date.now() - minMissingAgeMs),
    }),
    findOldVersionStorageKeys: async () => [],
    isStorageKeyReferenced: async (_tx, key) => key === referenced,
  };
  const audit: Pick<AuditRepository, "record"> = { record: async () => undefined };
  const runTx: TxRunner = async (fn) => fn({} as Tx);

  function getStorage(): R2ObjectStorage {
    if (!storage) throw new Error("Live R2 storage was not initialized.");
    return storage;
  }

  const service = (confirmBucket: string | undefined) =>
    new DocumentOrphanSweepService({
      repo,
      storage: getStorage(),
      audit,
      runTx,
      bucketName: bucket,
      confirmBucket,
      options: { prefix, minOrphanAgeMs: 0, maxDeletes: 10 },
      logger: createLogger("silent"),
    });

  beforeAll(() => {
    const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
    if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !bucket) {
      throw new Error("The four R2 settings are required for the live test.");
    }
    if (!/test/i.test(bucket)) {
      throw new Error("Refusing: the live test only runs against a bucket with 'test' in its name.");
    }
    if (process.env.DOCUMENT_SWEEP_CONFIRM_BUCKET !== bucket) {
      throw new Error("Refusing: set DOCUMENT_SWEEP_CONFIRM_BUCKET to the exact bucket name for this command.");
    }
    storage = new R2ObjectStorage({
      accountId: R2_ACCOUNT_ID,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      bucket,
    });
  });

  afterAll(async () => {
    if (!storage) return;
    for (const object of await storage.list(prefix)) await storage.delete(object.key);
  });

  it("refuses to execute without the bucket confirmation", async () => {
    await expect(service(undefined).execute()).rejects.toThrow(/confirmation/);
  });

  it("previews, then deletes only the unreferenced objects under its own prefix", async () => {
    for (const key of [orphanA, orphanB, referenced]) {
      await getStorage().put(key, Buffer.from("%PDF-1.7 live sweep test"), { contentType: "application/pdf" });
    }
    const listed = await getStorage().list(prefix);
    expect(listed.map((object) => object.key).sort()).toEqual([orphanA, orphanB, referenced].sort());
    expect(listed.every((object) => object.lastModified instanceof Date)).toBe(true);

    const preview = await service(bucket).preview();
    expect(preview).toMatchObject({
      mode: "DRY_RUN",
      listedObjects: 3,
      oldUnreferencedObjects: 2,
      deletedObjects: 0,
    });
    expect(await getStorage().list(prefix)).toHaveLength(3);

    const result = await service(bucket).execute();
    expect(result).toMatchObject({
      deletedObjects: 2,
      orphansRemaining: 0,
      itemsFailed: 0,
      status: "SUCCESS",
    });
    expect((await getStorage().list(prefix)).map((object) => object.key)).toEqual([referenced]);

    const kept = await getStorage().get(referenced);
    expect(kept).not.toBeNull();
    if (!kept) throw new Error("Referenced test object disappeared unexpectedly.");
    kept.body.destroy();
    expect(await getStorage().get(orphanA)).toBeNull();
  });
});
