import type { AttachmentStatus, EvaluationCriterion } from "@prisma/client";
import { findOrganizationAffiliation, hasRole, type ActorContext } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { Tx, TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { EvaluationCriterionRepository } from "../evaluation-criterion/evaluation-criteria.repository";
import type {
  AttachmentForIndustryEvaluation,
  IndustryEvaluationRecord,
  IndustryEvaluationRepository,
  IndustryEvaluationSnapshotEntry,
} from "./industry-evaluation.repository";
import type { SaveIndustryEvaluationInput } from "./industry-evaluation.validation";
import type { NotificationEmitter } from "../notification/notification.service";

export interface IndustryEvaluationServiceDeps {
  repo: IndustryEvaluationRepository;
  criteria: Pick<EvaluationCriterionRepository, "lockType" | "findActiveByType">;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
  notifications: NotificationEmitter;
}

const WRITABLE_STATUSES: readonly AttachmentStatus[] = ["ACTIVE", "COMPLETION_PENDING", "ENDED_EARLY"];
const NOT_FOUND = "Attachment not found.";
const CHANGED = "This evaluation was changed by someone else. Reload and try again.";

export function toIndustryEvaluationView(evaluation: IndustryEvaluationRecord) {
  return {
    id: evaluation.id,
    attachmentId: evaluation.attachmentId,
    submittedByUserId: evaluation.submittedByUserId,
    isLocked: evaluation.isLocked,
    lockedAt: evaluation.lockedAt,
    createdAt: evaluation.createdAt,
    updatedAt: evaluation.updatedAt,
    ratings: evaluation.ratings.map((rating) => ({
      criterionId: rating.criterionId,
      code: rating.criterion.code,
      name: rating.criterion.name,
      weight: rating.criterion.weight.toFixed(2),
      rating: rating.rating,
      comment: rating.comment,
    })),
    versions: evaluation.versions.map((version) => ({
      versionNumber: version.versionNumber,
      savedAt: version.savedAt,
      snapshot: version.snapshot,
    })),
  };
}
export type IndustryEvaluationView = ReturnType<typeof toIndustryEvaluationView>;

function ratingsChanged(
  current: IndustryEvaluationRecord["ratings"],
  desired: readonly { criterionId: string; rating: number; comment: string | null }[],
): boolean {
  if (current.length !== desired.length) return true;
  const currentByCriterion = new Map(current.map((rating) => [rating.criterionId, rating]));
  return desired.some((rating) => {
    const saved = currentByCriterion.get(rating.criterionId);
    return !saved || saved.rating !== rating.rating || saved.comment !== rating.comment;
  });
}

export class IndustryEvaluationService {
  constructor(private readonly deps: IndustryEvaluationServiceDeps) {}

  async saveForOrganizationSupervisor(
    actor: ActorContext,
    attachmentId: string,
    input: SaveIndustryEvaluationInput,
  ): Promise<IndustryEvaluationView> {
    this.requireOrganizationSupervisor(actor);
    const { repo, criteria, audit, runTx, notifications } = this.deps;

    return runTx(async (tx) => {
      const attachment = await repo.lockAttachment(tx, attachmentId);
      this.requireOrganizationAssignment(actor, attachment);
      this.requireWritableAttachment(attachment);
      if (attachment.studentUserId === actor.userId) throw Errors.notFound(NOT_FOUND);

      await criteria.lockType(tx, "INDUSTRY");
      const activeCriteria = await criteria.findActiveByType(tx, "INDUSTRY");
      this.requireCompleteRatings(activeCriteria, input);

      let current = await repo.lockEvaluation(tx, attachmentId);
      const isFirstSave = current === null;
      if (attachment.hasFinalizedEvaluation || current?.isLocked) {
        throw Errors.conflict("The industry evaluation is locked.");
      }

      if (!current) {
        await repo.createEvaluationIfMissing(tx, { attachmentId, submittedByUserId: actor.userId });
        current = await repo.lockEvaluation(tx, attachmentId);
      }
      if (!current) throw new Error("Industry evaluation was not available after conflict-safe creation.");
      if (current.isLocked) {
        throw Errors.conflict("The industry evaluation is locked.");
      }

      const ratingsById = new Map(input.ratings.map((rating) => [rating.criterionId, rating]));
      const ratings = activeCriteria.map((criterion) => {
        const rating = ratingsById.get(criterion.id);
        if (!rating) throw new Error(`Validated industry rating missing for criterion ${criterion.id}.`);
        return { criterionId: criterion.id, rating: rating.rating, comment: rating.comment ?? null };
      });
      if (!ratingsChanged(current.ratings, ratings)) return toIndustryEvaluationView(current);

      if (!(await repo.updateSubmitter(tx, { id: current.id, submittedByUserId: actor.userId }))) {
        throw Errors.conflict(CHANGED);
      }

      const snapshot = this.snapshot(activeCriteria, ratingsById);
      const versionNumber = (current.versions.at(-1)?.versionNumber ?? 0) + 1;

      await repo.replaceRatings(tx, current.id, ratings);
      await repo.insertVersion(tx, { evaluationId: current.id, versionNumber, snapshot });
      await audit.record(tx, {
        actorUserId: actor.userId,
        action: "INDUSTRY_EVALUATION_SAVED",
        targetType: "IndustryEvaluation",
        targetId: current.id,
        metadata: { versionNumber },
      });
      if (isFirstSave) {
        const parties = await notifications.attachmentParties(tx, attachmentId);
        await notifications.emit(tx, "INDUSTRY_EVALUATION_FIRST_SAVED", {
          recipientUserIds: parties?.universitySupervisorUserId ? [parties.universitySupervisorUserId] : [],
          actorUserId: actor.userId,
          entityId: current.id,
        });
      }

      const saved = await repo.findEvaluation(tx, attachmentId);
      if (!saved) throw new Error("Industry evaluation disappeared after it was saved.");
      return toIndustryEvaluationView(saved);
    });
  }

  async getForOrganizationSupervisor(actor: ActorContext, attachmentId: string): Promise<IndustryEvaluationView> {
    this.requireOrganizationSupervisor(actor);
    return this.getForAssignedActor(actor, attachmentId, "ORGANIZATION_SUPERVISOR");
  }

  async getForUniversitySupervisor(actor: ActorContext, attachmentId: string): Promise<IndustryEvaluationView> {
    this.requireUniversitySupervisor(actor);
    return this.getForAssignedActor(actor, attachmentId, "UNIVERSITY_SUPERVISOR");
  }

  private async getForAssignedActor(
    actor: ActorContext,
    attachmentId: string,
    role: "ORGANIZATION_SUPERVISOR" | "UNIVERSITY_SUPERVISOR",
  ): Promise<IndustryEvaluationView> {
    return this.deps.runTx(async (tx) => {
      const attachment = await this.deps.repo.findAttachment(tx, attachmentId);
      if (!attachment || attachment.studentUserId === actor.userId) throw Errors.notFound(NOT_FOUND);
      if (role === "ORGANIZATION_SUPERVISOR") {
        this.requireOrganizationAssignment(actor, attachment);
      } else if (
        !actor.profileIds.universitySupervisor ||
        attachment.universitySupervisorId !== actor.profileIds.universitySupervisor
      ) {
        throw Errors.notFound(NOT_FOUND);
      }
      const evaluation = await this.deps.repo.findEvaluation(tx, attachmentId);
      if (!evaluation) throw Errors.notFound("Industry evaluation not found.");
      return toIndustryEvaluationView(evaluation);
    });
  }

  private requireCompleteRatings(
    criteria: readonly EvaluationCriterion[],
    input: SaveIndustryEvaluationInput,
  ): void {
    if (criteria.length === 0) throw new Error("Invariant violated: no active INDUSTRY evaluation criteria.");
    const activeIds = new Set(criteria.map((criterion) => criterion.id));
    const submittedIds = new Set<string>();
    for (const [index, rating] of input.ratings.entries()) {
      if (!activeIds.has(rating.criterionId)) {
        throw Errors.validation([
          { path: `ratings.${index}.criterionId`, message: "Criterion is not active for industry evaluations." },
        ]);
      }
      if (submittedIds.has(rating.criterionId)) {
        throw Errors.validation([
          { path: `ratings.${index}.criterionId`, message: "Each active criterion must appear exactly once." },
        ]);
      }
      submittedIds.add(rating.criterionId);
    }

    const missing = criteria.filter((criterion) => !submittedIds.has(criterion.id));
    if (missing.length > 0) {
      throw Errors.validation([
        { path: "ratings", message: "A rating is required for every active industry criterion." },
      ]);
    }
  }

  private snapshot(
    criteria: readonly EvaluationCriterion[],
    ratings: ReadonlyMap<string, SaveIndustryEvaluationInput["ratings"][number]>,
  ): IndustryEvaluationSnapshotEntry[] {
    return criteria.map((criterion) => {
      const rating = ratings.get(criterion.id);
      if (!rating) throw new Error(`Validated industry rating missing for criterion ${criterion.id}.`);
      return {
        code: criterion.code,
        name: criterion.name,
        weight: criterion.weight.toFixed(2),
        rating: rating.rating,
        comment: rating.comment ?? null,
      };
    });
  }

  private requireWritableAttachment(attachment: AttachmentForIndustryEvaluation | null): asserts attachment is AttachmentForIndustryEvaluation {
    if (!attachment) throw Errors.notFound(NOT_FOUND);
    if (!WRITABLE_STATUSES.includes(attachment.status)) {
      throw Errors.conflict(`Industry evaluations cannot be saved while the attachment is ${attachment.status}.`);
    }
  }

  private requireOrganizationAssignment(actor: ActorContext, attachment: AttachmentForIndustryEvaluation | null): asserts attachment is AttachmentForIndustryEvaluation {
    if (!attachment || attachment.studentUserId === actor.userId) throw Errors.notFound(NOT_FOUND);
    const affiliation = findOrganizationAffiliation(actor, attachment.organizationId);
    if (!affiliation || affiliation.profileId !== attachment.organizationSupervisorId) {
      throw Errors.notFound(NOT_FOUND);
    }
  }

  private requireOrganizationSupervisor(actor: ActorContext): void {
    if (!hasRole(actor, "ORGANIZATION_SUPERVISOR")) throw Errors.forbidden();
  }

  private requireUniversitySupervisor(actor: ActorContext): void {
    if (!hasRole(actor, "UNIVERSITY_SUPERVISOR")) throw Errors.forbidden();
  }
}
