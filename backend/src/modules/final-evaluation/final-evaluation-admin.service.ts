import type { AttachmentStatus } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { FinalEvaluationResultsRepository } from "./final-evaluation-results.repository";
import type { AdminResultsQuery, ReopenInput } from "./final-evaluation-results.validation";
import { toResultView } from "./final-evaluation-results.view";
import type { NotificationEmitter } from "../notification/notification.service";

export interface FinalEvaluationAdminServiceDeps {
  repo: FinalEvaluationResultsRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  notifications: NotificationEmitter;
}

const CHANGED = "This evaluation was changed by someone else. Reload and try again.";

export class FinalEvaluationAdminService {
  constructor(private readonly deps: FinalEvaluationAdminServiceDeps) {}

  async list(actor: ActorContext, query: AdminResultsQuery) {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => (await this.deps.repo.listFinalized(tx, query)).map(toResultView));
  }

  async history(actor: ActorContext, attachmentId: string) {
    this.assertAdmin(actor);
    return this.deps.runTx(async (tx) => {
      const rows = await this.deps.repo.listForAttachment(tx, attachmentId);
      if (rows.length === 0) throw Errors.notFound("Evaluation not found.");
      return rows.map(toResultView);
    });
  }

  async reopen(actor: ActorContext, attachmentId: string, input: ReopenInput) {
    this.assertAdmin(actor);
    const { repo, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachment(tx, attachmentId);
      if (!attachment) throw Errors.notFound("Attachment not found.");
      if (attachment.status !== "COMPLETED" && attachment.status !== "ENDED_EARLY") {
        throw Errors.conflict(`Cannot reopen an evaluation while the attachment is ${attachment.status}.`);
      }
      const current = await repo.lockCurrent(tx, attachmentId);
      if (!current || current.status !== "FINALIZED") {
        throw Errors.conflict("Only a finalized evaluation can be reopened.");
      }

      if (!(await repo.supersede(tx, current.id))) throw Errors.conflict(CHANGED);
      const newId = await repo.insertReopenedDraft(tx, attachmentId);
      if (!newId) throw Errors.conflict("The attachment has no assigned University Supervisor.");
      await repo.linkSuperseded(tx, { oldId: current.id, newId });

      const fromStatus = attachment.status;
      const toStatus: AttachmentStatus = fromStatus === "COMPLETED" ? "COMPLETION_PENDING" : fromStatus;
      if (!(await repo.clearAttachmentOutcome(tx, { id: attachmentId, fromStatus, toStatus }))) {
        throw Errors.conflict(CHANGED);
      }

      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "FINAL_EVALUATION_REOPENED",
        targetType: "FinalEvaluation",
        targetId: newId,
        metadata: { attachmentId, supersededId: current.id, fromStatus, toStatus, reason: input.reason },
      });
      const parties = await notifications.attachmentParties(tx, attachmentId);
      await notifications.emit(tx, "FINAL_EVALUATION_REOPENED", {
        recipientUserIds: parties
          ? [parties.studentUserId, ...(parties.universitySupervisorUserId ? [parties.universitySupervisorUserId] : [])]
          : [],
        actorUserId: actor.userId,
        entityId: newId,
      });
      return { attachmentId, status: toStatus, supersededId: current.id, newEvaluationId: newId };
    });
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
