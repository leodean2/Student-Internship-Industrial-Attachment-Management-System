import type { AttachmentStatus, EvaluationCriterion } from "@prisma/client";
import { hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { EvaluationCriterionRepository } from "../evaluation-criterion/evaluation-criteria.repository";
import type {
  AttachmentForFinalEvaluation,
  FinalEvaluationRecord,
  FinalEvaluationRepository,
} from "./final-evaluation.repository";
import type { FinalizeFinalEvaluationInput, SaveFinalDraftInput } from "./final-evaluation.validation";
import type { NotificationEmitter } from "../notification/notification.service";

export interface FinalEvaluationServiceDeps {
  repo: FinalEvaluationRepository;
  criteria: Pick<EvaluationCriterionRepository, "lockType" | "findActiveByType">;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  notifications: NotificationEmitter;
}

const WRITABLE_STATUSES: readonly AttachmentStatus[] = ["COMPLETION_PENDING", "ENDED_EARLY"];
const NOT_FOUND = "Attachment not found.";
const CHANGED = "This evaluation was changed by someone else. Reload and try again.";

export function computeOverallScore(entries: readonly { rating: number; weight: string }[]): string {
  const weighted = entries.reduce((sum, entry) => sum + entry.rating * Number(entry.weight.replace(".", "")), 0);
  const hundredths = Math.floor((weighted + 50) / 100);
  return `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, "0")}`;
}

export function toFinalEvaluationView(evaluation: FinalEvaluationRecord) {
  return {
    id: evaluation.id,
    attachmentId: evaluation.attachmentId,
    status: evaluation.status,
    outcome: evaluation.outcome,
    overallScore: evaluation.overallScore ? evaluation.overallScore.toFixed(2) : null,
    finalizedAt: evaluation.finalizedAt,
    industryEvaluationVersionUsed: evaluation.industryEvaluationVersionUsed?.versionNumber ?? null,
    ratings: evaluation.ratings.map((rating) => ({
      criterionId: rating.criterionId,
      code: rating.criterion.code,
      name: rating.criterion.name,
      weight: rating.criterion.weight.toFixed(2),
      rating: rating.rating,
      comment: rating.comment,
    })),
  };
}
export type FinalEvaluationView = ReturnType<typeof toFinalEvaluationView>;

export class FinalEvaluationService {
  constructor(private readonly deps: FinalEvaluationServiceDeps) {}

  async activeCriteria(actor: ActorContext) {
    this.profileIdOf(actor);
    return this.deps.runTx(async (tx) =>
      (await this.deps.criteria.findActiveByType(tx, "FINAL")).map((criterion) => ({
        id: criterion.id,
        code: criterion.code,
        name: criterion.name,
        weight: criterion.weight.toFixed(2),
      })),
    );
  }

  async get(actor: ActorContext, attachmentId: string): Promise<FinalEvaluationView> {
    const profileId = this.profileIdOf(actor);
    return this.deps.runTx(async (tx) => {
      const attachment = await this.deps.repo.findAttachment(tx, attachmentId);
      this.requireAssigned(actor, profileId, attachment);
      const current = await this.deps.repo.findCurrent(tx, attachmentId);
      if (!current) throw Errors.notFound("Final evaluation not found.");
      return toFinalEvaluationView(current);
    });
  }

  async saveDraft(actor: ActorContext, attachmentId: string, input: SaveFinalDraftInput): Promise<FinalEvaluationView> {
    const profileId = this.profileIdOf(actor);
    const { repo, criteria, audit, runTx } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachmentForShare(tx, attachmentId);
      this.requireAssigned(actor, profileId, attachment);
      this.requireWritable(attachment);

      await criteria.lockType(tx, "FINAL");
      const active = await criteria.findActiveByType(tx, "FINAL");
      this.requireKnownCriteria(active, input);

      const created = await repo.createDraftIfMissing(tx, { attachmentId, userId: actor.userId });
      const current = await repo.lockCurrent(tx, attachmentId);
      if (!current) throw new Error("Final evaluation was not available after conflict-safe creation.");
      if (current.status !== "DRAFT") throw Errors.conflict("This evaluation is already finalized.");

      if (!(await repo.updateDraft(tx, { id: current.id, userId: actor.userId, outcome: input.outcome ?? null }))) {
        throw Errors.conflict(CHANGED);
      }
      await repo.replaceRatings(
        tx,
        current.id,
        input.ratings.map((rating) => ({
          criterionId: rating.criterionId,
          rating: rating.rating,
          comment: rating.comment ?? null,
        })),
      );
      if (created) {
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "FINAL_EVALUATION_CREATED",
          targetType: "FinalEvaluation",
          targetId: current.id,
          metadata: { attachmentId },
        });
      }
      const saved = await repo.findCurrent(tx, attachmentId);
      if (!saved) throw new Error("Final evaluation disappeared after it was saved.");
      return toFinalEvaluationView(saved);
    });
  }

  async finalize(
    actor: ActorContext,
    attachmentId: string,
    input: FinalizeFinalEvaluationInput,
  ): Promise<FinalEvaluationView> {
    const profileId = this.profileIdOf(actor);
    const { repo, criteria, audit, runTx, notifications } = this.deps;
    return runTx(async (tx) => {
      const attachment = await repo.lockAttachment(tx, attachmentId);
      this.requireAssigned(actor, profileId, attachment);
      this.requireWritable(attachment);

      await criteria.lockType(tx, "FINAL");
      const active = await criteria.findActiveByType(tx, "FINAL");
      const current = await repo.lockCurrent(tx, attachmentId);
      if (!current) throw Errors.conflict("Save a draft before finalizing.");
      if (current.status !== "DRAFT") throw Errors.conflict("This evaluation is already finalized.");
      this.requireCompleteRatings(active, current.ratings);

      const overallScore = computeOverallScore(
        current.ratings.map((rating) => ({ rating: rating.rating, weight: rating.criterion.weight.toFixed(2) })),
      );
      const industryVersionId = await repo.freezeIndustryEvaluation(tx, attachmentId);
      if (industryVersionId === null) throw Errors.conflict("The organization supervisor must save an industry evaluation before finalization.");
      const fromStatus = attachment.status;

      if (!(await repo.markFinalized(tx, {
        id: current.id,
        userId: actor.userId,
        outcome: input.outcome,
        overallScore,
        industryVersionId,
      }))) {
        throw Errors.conflict(CHANGED);
      }
      if (!(await repo.completeAttachment(tx, { id: attachmentId, fromStatus, outcome: input.outcome }))) {
        throw Errors.conflict(CHANGED);
      }

      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "FINAL_EVALUATION_FINALIZED",
        targetType: "FinalEvaluation",
        targetId: current.id,
        metadata: { attachmentId, outcome: input.outcome, usedIndustryVersion: true },
      });
      if (fromStatus === "COMPLETION_PENDING") {
        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "ATTACHMENT_COMPLETED",
          targetType: "Attachment",
          targetId: attachmentId,
          metadata: { fromStatus, toStatus: "COMPLETED", outcome: input.outcome },
        });
      }
      const parties = await notifications.attachmentParties(tx, attachmentId);
      await notifications.emit(tx, "FINAL_EVALUATION_FINALIZED", {
        recipientUserIds: parties ? [parties.studentUserId] : [],
        actorUserId: actor.userId,
        entityId: current.id,
      });

      const saved = await repo.findCurrent(tx, attachmentId);
      if (!saved) throw new Error("Final evaluation disappeared after it was finalized.");
      return toFinalEvaluationView(saved);
    });
  }

  private requireKnownCriteria(active: readonly EvaluationCriterion[], input: SaveFinalDraftInput): void {
    const activeIds = new Set(active.map((criterion) => criterion.id));
    const seen = new Set<string>();
    for (const [index, rating] of input.ratings.entries()) {
      if (!activeIds.has(rating.criterionId) || seen.has(rating.criterionId)) {
        throw Errors.validation([
          { path: `ratings.${index}.criterionId`, message: "Each rating must use a distinct active final criterion." },
        ]);
      }
      seen.add(rating.criterionId);
    }
  }

  private requireCompleteRatings(
    active: readonly EvaluationCriterion[],
    ratings: readonly { criterionId: string }[],
  ): void {
    if (active.length === 0) throw new Error("Invariant violated: no active FINAL evaluation criteria.");
    const saved = new Set(ratings.map((rating) => rating.criterionId));
    const activeIds = new Set(active.map((criterion) => criterion.id));
    const complete =
      active.every((criterion) => saved.has(criterion.id)) &&
      ratings.every((rating) => activeIds.has(rating.criterionId));
    if (!complete) {
      throw Errors.validation([
        {
          path: "ratings",
          message: "Every active final criterion needs a rating. If the criteria changed, review and save the draft again.",
        },
      ]);
    }
  }

  private requireWritable(
    attachment: AttachmentForFinalEvaluation | null,
  ): asserts attachment is AttachmentForFinalEvaluation {
    if (!attachment) throw Errors.notFound(NOT_FOUND);
    if (!WRITABLE_STATUSES.includes(attachment.status)) {
      throw Errors.conflict(`Final evaluations cannot be changed while the attachment is ${attachment.status}.`);
    }
  }

  private requireAssigned(
    actor: ActorContext,
    profileId: string,
    attachment: AttachmentForFinalEvaluation | null,
  ): asserts attachment is AttachmentForFinalEvaluation {
    if (!attachment || attachment.studentUserId === actor.userId || attachment.universitySupervisorId !== profileId) {
      throw Errors.notFound(NOT_FOUND);
    }
  }

  private profileIdOf(actor: ActorContext): string {
    const profileId = actor.profileIds.universitySupervisor;
    if (!hasRole(actor, "UNIVERSITY_SUPERVISOR") || !profileId) throw Errors.forbidden();
    return profileId;
  }
}
