import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { isUniqueViolation } from "../../shared/db/errors";
import { SYSTEM_USER_ID } from "../../shared/system-user";
import type { NotificationEmitter } from "../notification/notification.service";
import {
  LIFECYCLE_BATCH_SIZE,
  type AttachmentLifecycleRepository,
  type BlockedSummary,
  type LifecycleRunStatus,
} from "./lifecycle.repository";

export interface LifecycleLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export interface AttachmentLifecycleServiceDeps {
  repo: AttachmentLifecycleRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  logger: LifecycleLogger;
  notifications: NotificationEmitter;
  batchSize?: number;
}

export interface LifecycleRunResult {
  activated: number;
  completionPending: number;
  skipped: number;
  failed: number;
  blockedNoSupervisor: number;
  blockedStudentInactive: number;
  truncated: boolean;
  itemsProcessed: number;
  itemsFailed: number;
  status: LifecycleRunStatus;
}

export interface LifecyclePreview {
  wouldActivate: number;
  wouldCompletionPending: number;
  blockedNoSupervisor: BlockedSummary;
  blockedStudentInactive: BlockedSummary;
  truncated: boolean;
}

type Step = "ACTIVATE" | "COMPLETE";

interface Counters {
  applied: number;
  skipped: number;
  failed: number;
}

const STEP_AUDIT = {
  ACTIVATE: { action: "ATTACHMENT_ACTIVATED", fromStatus: "CONFIRMED", toStatus: "ACTIVE" },
  COMPLETE: { action: "ATTACHMENT_COMPLETION_PENDING", fromStatus: "ACTIVE", toStatus: "COMPLETION_PENDING" },
} as const;

export class AttachmentLifecycleService {
  private readonly batchSize: number;

  constructor(private readonly deps: AttachmentLifecycleServiceDeps) {
    this.batchSize = deps.batchSize ?? LIFECYCLE_BATCH_SIZE;
  }

  async preview(): Promise<LifecyclePreview> {
    const { repo, runTx, logger } = this.deps;
    const candidates = await runTx((tx) => repo.findCandidates(tx, this.batchSize));
    const preview: LifecyclePreview = {
      wouldActivate: candidates.activatable.length,
      wouldCompletionPending: candidates.completionDue.length,
      blockedNoSupervisor: candidates.blockedNoSupervisor,
      blockedStudentInactive: candidates.blockedStudentInactive,
      truncated: candidates.truncated,
    };
    logger.info({ ...preview, mode: "dry-run" }, "attachment lifecycle preview");
    return preview;
  }

  async run(): Promise<LifecycleRunResult> {
    const { repo, runTx, logger } = this.deps;
    const jobRunId = await runTx((tx) => repo.startJobRun(tx));

    let result: LifecycleRunResult;
    try {
      result = await this.execute();
    } catch (error) {
      try {
        await runTx((tx) => repo.finishJobRun(tx, jobRunId, { itemsProcessed: 0, itemsFailed: 0, status: "FAILED" }));
      } catch (finishError) {
        logger.error({ jobRunId, error: describe(finishError) }, "could not finalize the failed job run");
      }
      throw error;
    }

    await runTx((tx) =>
      repo.finishJobRun(tx, jobRunId, {
        itemsProcessed: result.itemsProcessed,
        itemsFailed: result.itemsFailed,
        status: result.status,
      }),
    );
    logger.info({ jobRunId, ...result }, "attachment lifecycle run finished");
    return result;
  }

  private async execute(): Promise<LifecycleRunResult> {
    const { repo, runTx, logger, notifications } = this.deps;
    const candidates = await runTx((tx) => repo.findCandidates(tx, this.batchSize));

    if (candidates.blockedNoSupervisor.count > 0) {
      logger.warn(
        { count: candidates.blockedNoSupervisor.count, sampleIds: candidates.blockedNoSupervisor.sampleIds },
        "attachments past their start date have no University Supervisor and stay CONFIRMED",
      );
    }
    if (candidates.blockedStudentInactive.count > 0) {
      logger.warn(
        { count: candidates.blockedStudentInactive.count, sampleIds: candidates.blockedStudentInactive.sampleIds },
        "attachments past their start date belong to students whose account is not ACTIVE and stay CONFIRMED",
      );
    }
    if (candidates.truncated) {
      logger.warn({ batchSize: this.batchSize }, "more attachments are due than fit in one run; run again to continue");
    }

    if (
      candidates.blockedNoSupervisor.sampleIds.length > 0 ||
      candidates.blockedStudentInactive.sampleIds.length > 0
    ) {
      try {
        await runTx(async (tx) => {
          const adminUserIds = await notifications.adminUserIds(tx);
          for (const id of candidates.blockedNoSupervisor.sampleIds) {
            await notifications.emit(tx, "ATTACHMENT_BLOCKED_NO_SUPERVISOR", {
              recipientUserIds: adminUserIds,
              actorUserId: SYSTEM_USER_ID,
              entityId: id,
              dedupeKey: id,
            });
          }
          for (const id of candidates.blockedStudentInactive.sampleIds) {
            await notifications.emit(tx, "ATTACHMENT_BLOCKED_STUDENT_INACTIVE", {
              recipientUserIds: adminUserIds,
              actorUserId: SYSTEM_USER_ID,
              entityId: id,
              dedupeKey: id,
            });
          }
        });
      } catch (error) {
        logger.warn(
          { error: describe(error) },
          "could not record blocked-attachment notifications; the job continues",
        );
      }
    }

    const activation: Counters = { applied: 0, skipped: 0, failed: 0 };
    const completion: Counters = { applied: 0, skipped: 0, failed: 0 };
    for (const id of candidates.activatable) await this.applyOne("ACTIVATE", id, activation);
    for (const id of candidates.completionDue) await this.applyOne("COMPLETE", id, completion);

    const skipped = activation.skipped + completion.skipped;
    const failed = activation.failed + completion.failed;
    const itemsProcessed = activation.applied + completion.applied + skipped + failed;
    const status: LifecycleRunStatus =
      failed === 0 ? "SUCCESS" : failed === itemsProcessed ? "FAILED" : "PARTIAL_FAILURE";

    return {
      activated: activation.applied,
      completionPending: completion.applied,
      skipped,
      failed,
      blockedNoSupervisor: candidates.blockedNoSupervisor.count,
      blockedStudentInactive: candidates.blockedStudentInactive.count,
      truncated: candidates.truncated,
      itemsProcessed,
      itemsFailed: failed,
      status,
    };
  }

  private async applyOne(step: Step, id: string, counters: Counters): Promise<void> {
    const { repo, audit, runTx, logger, notifications } = this.deps;
    const spec = STEP_AUDIT[step];
    try {
      const applied = await runTx(async (tx) => {
        if (!(await repo.lockAttachment(tx, id))) return false;
        const moved = step === "ACTIVATE" ? await repo.activate(tx, id) : await repo.markCompletionPending(tx, id);
        if (!moved) return false;
        await audit.record(tx, {
          actorUserId: SYSTEM_USER_ID,
          action: spec.action,
          targetType: "Attachment",
          targetId: id,
          metadata: { fromStatus: spec.fromStatus, toStatus: spec.toStatus },
        });
        const parties = await notifications.attachmentParties(tx, id);
        if (!parties) throw new Error("Attachment is missing notification parties after lifecycle transition.");
        await notifications.emit(tx, step === "ACTIVATE" ? "ATTACHMENT_ACTIVATED" : "ATTACHMENT_COMPLETION_PENDING", {
          recipientUserIds: [
            parties.studentUserId,
            parties.organizationSupervisorUserId,
            ...(parties.universitySupervisorUserId ? [parties.universitySupervisorUserId] : []),
          ],
          actorUserId: SYSTEM_USER_ID,
          entityId: id,
        });
        return true;
      });
      if (applied) counters.applied += 1;
      else counters.skipped += 1;
    } catch (error) {
      counters.failed += 1;
      logger.warn(
        {
          attachmentId: id,
          step,
          reason: isUniqueViolation(error) ? "unique-violation" : "error",
          error: describe(error),
        },
        "attachment lifecycle transition failed and was rolled back",
      );
    }
  }
}

function describe(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}
