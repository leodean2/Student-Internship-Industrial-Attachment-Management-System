import type { TxRunner } from "../../infrastructure/transaction";
import {
  EVALUATION_CRITERIA_SEED,
  EVALUATION_TYPES,
  assertSeedTotals,
  type EvaluationTypeName,
  type SeedCriterion,
} from "./evaluation-criteria.seed-data";
import { evaluationTypeLockKey } from "./evaluation-criteria.lock";
import { acquireTransactionLock } from "../../infrastructure/advisory-lock";

export interface SeedResult {
  created: string[];
  unchanged: string[];
}

export class DryRunRollback extends Error {
  constructor(readonly result: SeedResult) {
    super("Dry run: transaction rolled back");
  }
}

export async function seedEvaluationCriteria(
  runTx: TxRunner,
  options: { commit: boolean; criteria?: readonly SeedCriterion[] },
): Promise<SeedResult> {
  const criteria = options.criteria ?? EVALUATION_CRITERIA_SEED;
  assertSeedTotals(criteria);

  return runTx(async (tx) => {
    for (const type of EVALUATION_TYPES) {
      await acquireTransactionLock(tx, evaluationTypeLockKey(type));
    }

    const existing = await tx.evaluationCriterion.findMany({
      where: { code: { in: criteria.map((criterion) => criterion.code) } },
    });
    const byCode = new Map(existing.map((row) => [row.code, row]));
    const result: SeedResult = { created: [], unchanged: [] };

    for (const criterion of criteria) {
      const row = byCode.get(criterion.code);
      if (row) {
        const same =
          row.name === criterion.name &&
          row.weight.toFixed(2) === criterion.weight &&
          row.evaluationType === criterion.evaluationType &&
          row.isActive;
        if (!same) {
          throw new Error(`Criterion ${criterion.code} already exists with different values; refusing to overwrite`);
        }
        result.unchanged.push(criterion.code);
      } else {
        await tx.evaluationCriterion.create({
          data: {
            code: criterion.code,
            name: criterion.name,
            weight: criterion.weight,
            evaluationType: criterion.evaluationType,
            isActive: true,
          },
        });
        result.created.push(criterion.code);
      }
    }

    const sums = await tx.$queryRaw<{ evaluationType: string; total: string }[]>`
      SELECT "evaluationType"::text AS "evaluationType", COALESCE(SUM("weight"), 0)::text AS "total"
        FROM evaluation_criteria
       WHERE "isActive" = true
       GROUP BY "evaluationType"`;
    for (const type of EVALUATION_TYPES) {
      const total = sums.find((row) => row.evaluationType === type)?.total ?? "0";
      if (Number(total) !== 100) throw new Error(`Active ${type} criteria total ${total}, expected 100.00`);
    }

    if (!options.commit) throw new DryRunRollback(result);
    return result;
  });
}
