import type { Logger } from "pino";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { SYSTEM_USER_ID } from "../../shared/system-user";
import type { ObjectStorage } from "../document/document.storage";
import type { OrphanSweepRepository } from "./orphan-sweep.repository";

export const SWEEP_DEFAULTS = {
  prefix: "documents/",
  minOrphanAgeMs: 24 * 60 * 60 * 1000,
  minMissingAgeMs: 60 * 60 * 1000,
  maxDeletes: 100,
} as const;

export interface OrphanSweepOptions {
  prefix?: string;
  minOrphanAgeMs?: number;
  minMissingAgeMs?: number;
  maxDeletes?: number;
}

export interface OrphanSweepResult {
  mode: "DRY_RUN" | "EXECUTE";
  listedObjects: number;
  oldUnreferencedObjects: number;
  orphansRemaining: number;
  deletedObjects: number;
  missingOldVersionObjects: number;
  itemsFailed: number;
  jobRunId?: string;
  status?: "SUCCESS" | "PARTIAL_FAILURE" | "FAILED";
}

export interface OrphanSweepDeps {
  repo: OrphanSweepRepository;
  storage: Pick<ObjectStorage, "list" | "delete">;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  bucketName: string;
  confirmBucket?: string;
  options?: OrphanSweepOptions;
  logger: Logger;
}

interface ResolvedSweepOptions {
  prefix: string;
  minOrphanAgeMs: number;
  minMissingAgeMs: number;
  maxDeletes: number;
}

function resolveOptions(options: OrphanSweepOptions = {}): ResolvedSweepOptions {
  const resolved = { ...SWEEP_DEFAULTS, ...options };
  if (!/^documents[a-z0-9-]*\/$/.test(resolved.prefix)) {
    throw new Error("Document sweep prefix must be a scoped documents/ prefix.");
  }
  if (!Number.isFinite(resolved.minOrphanAgeMs) || resolved.minOrphanAgeMs < 0) {
    throw new RangeError("Document sweep orphan age must be a non-negative number.");
  }
  if (!Number.isFinite(resolved.minMissingAgeMs) || resolved.minMissingAgeMs < 0) {
    throw new RangeError("Document sweep missing age must be a non-negative number.");
  }
  if (!Number.isInteger(resolved.maxDeletes) || resolved.maxDeletes < 1) {
    throw new RangeError("Document sweep maxDeletes must be a positive integer.");
  }
  return resolved;
}

function describeError(error: unknown): string {
  if (error && typeof error === "object") {
    const e = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } };
    return [e.name, e.Code, e.$metadata?.httpStatusCode].filter(Boolean).join(" ") || "Error";
  }
  return "UnknownError";
}

function statusFor(processed: number, failed: number): "SUCCESS" | "PARTIAL_FAILURE" | "FAILED" {
  if (failed === 0) return "SUCCESS";
  return failed >= processed ? "FAILED" : "PARTIAL_FAILURE";
}

export class DocumentOrphanSweepService {
  private readonly options: ResolvedSweepOptions;

  constructor(private readonly deps: OrphanSweepDeps) {
    this.options = resolveOptions(deps.options);
  }

  async preview(): Promise<OrphanSweepResult> {
    const result = await this.inspect(false);
    this.deps.logger.info({ ...result, mode: "DRY_RUN" }, "document storage orphan sweep preview finished");
    return { mode: "DRY_RUN", ...result };
  }

  async execute(): Promise<OrphanSweepResult> {
    if (!this.deps.bucketName || this.deps.confirmBucket !== this.deps.bucketName) {
      throw new Error("Document sweep execution requires confirmation of the configured bucket.");
    }
    const { repo, runTx } = this.deps;
    const jobRunId = await runTx((tx) => repo.startJobRun(tx));
    let counts = {
      listedObjects: 0,
      oldUnreferencedObjects: 0,
      orphansRemaining: 0,
      deletedObjects: 0,
      missingOldVersionObjects: 0,
      itemsFailed: 0,
    };
    let fatalError: unknown;

    try {
      counts = await this.inspect(true);
    } catch (error) {
      fatalError = error;
      counts.itemsFailed += 1;
      this.deps.logger.error(
        { error: describeError(error), jobRunId },
        "document storage orphan sweep scan failed",
      );
    }

    const itemsProcessed = Math.max(1, counts.listedObjects + counts.missingOldVersionObjects);
    const status = statusFor(itemsProcessed, counts.itemsFailed);
    const result: OrphanSweepResult = {
      mode: "EXECUTE",
      ...counts,
      jobRunId,
      status,
    };
    await runTx(async (tx) => {
      await repo.finishJobRun(tx, jobRunId, {
        itemsProcessed,
        itemsFailed: Math.min(counts.itemsFailed, itemsProcessed),
        status,
      });
      await this.deps.audit.record(tx, {
        actorUserId: SYSTEM_USER_ID,
        action: "DOCUMENT_ORPHAN_SWEEP",
        targetType: "DocumentStorageSweep",
        targetId: jobRunId,
        metadata: {
          ...counts,
        },
      });
    });
    this.deps.logger.info(result, "document storage orphan sweep finished");
    if (fatalError !== undefined) throw fatalError;
    return result;
  }

  private async inspect(deleteOrphans: boolean) {
    const objects = (await this.deps.storage.list(this.options.prefix)).filter((object) =>
      object.key.startsWith(this.options.prefix),
    );
    const { orphanCutoff, missingVersionCutoff } = await this.deps.runTx((tx) =>
      this.deps.repo.cutoffs(tx, this.options.minOrphanAgeMs, this.options.minMissingAgeMs),
    );
    const missingCandidates = await this.deps.runTx((tx) =>
      this.deps.repo.findOldVersionStorageKeys(tx, missingVersionCutoff, this.options.prefix),
    );
    const storedKeys = new Set(objects.map((object) => object.key));
    const missingOldVersionObjects = missingCandidates.filter((key) => !storedKeys.has(key)).length;
    const eligibleObjects = objects
      .filter((object) => object.lastModified && object.lastModified < orphanCutoff)
      .sort((left, right) => left.lastModified!.getTime() - right.lastModified!.getTime());
    let oldUnreferencedObjects = 0;
    let orphansRemaining = 0;
    let deletedObjects = 0;
    let itemsFailed = 0;

    for (const object of eligibleObjects) {
      try {
        const referenced = await this.deps.runTx((tx) => this.deps.repo.isStorageKeyReferenced(tx, object.key));
        if (referenced) continue;
        oldUnreferencedObjects += 1;
        if (deleteOrphans) {
          if (deletedObjects < this.options.maxDeletes) {
            await this.deps.storage.delete(object.key);
            deletedObjects += 1;
          }
        }
      } catch (error) {
        itemsFailed += 1;
        this.deps.logger.warn({ error: describeError(error) }, "document orphan could not be inspected");
      }
    }
    orphansRemaining = oldUnreferencedObjects - deletedObjects;

    return {
      listedObjects: objects.length,
      oldUnreferencedObjects,
      orphansRemaining,
      deletedObjects,
      missingOldVersionObjects,
      itemsFailed,
    };
  }
}
