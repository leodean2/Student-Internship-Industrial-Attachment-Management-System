import type { EvaluationCriterion } from "@prisma/client";
import type { Tx } from "../../infrastructure/transaction";
import { acquireTransactionLock } from "../../infrastructure/advisory-lock";
import type { EvaluationTypeName } from "./evaluation-criteria.seed-data";
import { evaluationTypeLockKey } from "./evaluation-criteria.lock";

export interface EvaluationCriterionRepository {
  lockType(tx: Tx, type: EvaluationTypeName): Promise<void>;
  findActiveByType(tx: Tx, type: EvaluationTypeName): Promise<EvaluationCriterion[]>;
  findByCodes(tx: Tx, codes: readonly string[]): Promise<EvaluationCriterion[]>;
  insert(
    tx: Tx,
    input: { code: string; name: string; weight: string; evaluationType: EvaluationTypeName; createdByUserId: string },
  ): Promise<EvaluationCriterion>;
  update(tx: Tx, id: string, input: { name: string; weight: string }): Promise<void>;
  deactivate(tx: Tx, ids: readonly string[]): Promise<void>;
  referencedIds(tx: Tx, ids: readonly string[]): Promise<Set<string>>;
  activeTotalHundredths(tx: Tx, type: EvaluationTypeName): Promise<number>;
}

export class PrismaEvaluationCriterionRepository implements EvaluationCriterionRepository {
  async lockType(tx: Tx, type: EvaluationTypeName): Promise<void> {
    await acquireTransactionLock(tx, evaluationTypeLockKey(type));
  }

  async findActiveByType(tx: Tx, type: EvaluationTypeName): Promise<EvaluationCriterion[]> {
    return tx.evaluationCriterion.findMany({
      where: { evaluationType: type, isActive: true },
      orderBy: { code: "asc" },
    });
  }

  async findByCodes(tx: Tx, codes: readonly string[]): Promise<EvaluationCriterion[]> {
    if (codes.length === 0) return [];
    return tx.evaluationCriterion.findMany({ where: { code: { in: [...codes] } } });
  }

  async insert(
    tx: Tx,
    input: { code: string; name: string; weight: string; evaluationType: EvaluationTypeName; createdByUserId: string },
  ): Promise<EvaluationCriterion> {
    return tx.evaluationCriterion.create({ data: { ...input, isActive: true } });
  }

  async update(tx: Tx, id: string, input: { name: string; weight: string }): Promise<void> {
    await tx.evaluationCriterion.update({
      where: { id },
      data: { name: input.name, weight: input.weight, isActive: true },
    });
  }

  async deactivate(tx: Tx, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await tx.evaluationCriterion.updateMany({ where: { id: { in: [...ids] } }, data: { isActive: false } });
  }

  async referencedIds(tx: Tx, ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const list = [...ids];
    // Blocks concurrent rating inserts through their criterion foreign-key key-share lock.
    await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM evaluation_criteria WHERE "id" = ANY(${list}::text[]) FOR UPDATE`;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "criterionId" AS id FROM final_evaluation_ratings WHERE "criterionId" = ANY(${list}::text[])
      UNION
      SELECT "criterionId" AS id FROM industry_evaluation_ratings WHERE "criterionId" = ANY(${list}::text[])`;
    return new Set(rows.map((row) => row.id));
  }

  async activeTotalHundredths(tx: Tx, type: EvaluationTypeName): Promise<number> {
    const rows = await tx.$queryRaw<{ total: string }[]>`
      SELECT (COALESCE(SUM("weight"), 0) * 100)::bigint::text AS total
        FROM evaluation_criteria
       WHERE "evaluationType"::text = ${type} AND "isActive" = true`;
    return Number(rows[0]?.total ?? "0");
  }
}
