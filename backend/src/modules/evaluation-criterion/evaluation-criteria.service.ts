import { Prisma, type EvaluationCriterion } from "@prisma/client";
import type { ActorContext } from "../auth/actor-context";
import { hasRole } from "../auth/actor-context";
import type { AuditRepository } from "../audit/audit.repository";
import type { TxRunner } from "../../infrastructure/transaction";
import { Errors } from "../../shared/errors";
import type { EvaluationCriterionRepository } from "./evaluation-criteria.repository";
import type { EvaluationTypeName } from "./evaluation-criteria.seed-data";
import { formatHundredths, setIssues, toHundredths, type ReplaceSetInput } from "./evaluation-criteria.validation";

export interface EvaluationCriteriaServiceDeps {
  repo: EvaluationCriterionRepository;
  audit: Pick<AuditRepository, "record">;
  runTx: TxRunner;
}

const TOTAL_HUNDREDTHS = 10_000;
const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export class EvaluationCriteriaService {
  constructor(private readonly deps: EvaluationCriteriaServiceDeps) {}

  async getActiveSet(actor: ActorContext, type: EvaluationTypeName): Promise<EvaluationCriterion[]> {
    this.assertAdmin(actor);
    return this.deps.runTx((tx) => this.deps.repo.findActiveByType(tx, type));
  }

  async replaceActiveSet(
    actor: ActorContext,
    type: EvaluationTypeName,
    input: ReplaceSetInput,
  ): Promise<EvaluationCriterion[]> {
    this.assertAdmin(actor);
    const issues = setIssues(input.criteria);
    if (issues.length > 0) throw Errors.validation(issues);
    const desired = input.criteria.map((criterion) => ({
      code: criterion.code,
      name: criterion.name,
      weight: formatHundredths(toHundredths(criterion.weight)),
    }));
    const desiredCodes = new Set(desired.map((criterion) => criterion.code));
    const { repo, audit, runTx } = this.deps;

    try {
      return await runTx(async (tx) => {
        await repo.lockType(tx, type);

        const activeBefore = await repo.findActiveByType(tx, type);
        const existing = new Map((await repo.findByCodes(tx, [...desiredCodes])).map((row) => [row.code, row]));

        for (const criterion of desired) {
          const row = existing.get(criterion.code);
          if (row && row.evaluationType !== type) {
            throw Errors.conflict(`Code ${criterion.code} already belongs to the ${row.evaluationType} criteria.`);
          }
        }

        const changed = desired.filter((criterion) => {
          const row = existing.get(criterion.code);
          return row !== undefined && (row.name !== criterion.name || row.weight.toFixed(2) !== criterion.weight);
        });
        const changedRows = changed.map((criterion) => existing.get(criterion.code)!);
        const referenced = await repo.referencedIds(tx, changedRows.map((row) => row.id));
        const blocked = changed.filter((criterion) => referenced.has(existing.get(criterion.code)!.id));
        if (blocked.length > 0) {
          throw Errors.conflict(
            `Criteria already used in evaluations cannot change name or weight: ${blocked
              .map((criterion) => criterion.code)
              .join(", ")}. Deactivate them and add a new code instead.`,
          );
        }

        const changedCodes = new Set(changed.map((criterion) => criterion.code));
        const created: string[] = [];
        const updated: string[] = [];
        const reactivated: string[] = [];
        for (const criterion of desired) {
          const row = existing.get(criterion.code);
          if (!row) {
            await repo.insert(tx, {
              code: criterion.code,
              name: criterion.name,
              weight: criterion.weight,
              evaluationType: type,
              createdByUserId: actor.userId,
            });
            created.push(criterion.code);
          } else if (changedCodes.has(criterion.code) || !row.isActive) {
            await repo.update(tx, row.id, { name: criterion.name, weight: criterion.weight });
            (changedCodes.has(criterion.code) ? updated : reactivated).push(criterion.code);
          }
        }

        const omitted = activeBefore.filter((row) => !desiredCodes.has(row.code));
        await repo.deactivate(tx, omitted.map((row) => row.id));
        const deactivated = omitted.map((row) => row.code);

        if (created.length + updated.length + reactivated.length + deactivated.length === 0) {
          return repo.findActiveByType(tx, type);
        }

        const total = await repo.activeTotalHundredths(tx, type);
        if (total !== TOTAL_HUNDREDTHS) {
          throw new Error(`Invariant violated: active ${type} criteria total ${formatHundredths(total)}`);
        }

        await audit.record(tx, {
          actorUserId: actor.userId,
          action: "EVALUATION_CRITERIA_REPLACED",
          targetType: "EvaluationCriteriaSet",
          targetId: type,
          metadata: { evaluationType: type, created, updated, reactivated, deactivated, total: "100.00" },
        });
        return repo.findActiveByType(tx, type);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw Errors.conflict("A criterion with one of these codes already exists.");
      throw error;
    }
  }

  private assertAdmin(actor: ActorContext): void {
    if (!hasRole(actor, "ADMIN")) throw Errors.forbidden();
  }
}
