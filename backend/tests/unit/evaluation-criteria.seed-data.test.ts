import { describe, expect, it } from "vitest";
import {
  EVALUATION_CRITERIA_SEED,
  assertSeedTotals,
  totalsByType,
  type SeedCriterion,
} from "../../src/modules/evaluation-criterion/evaluation-criteria.seed-data";

describe("evaluation criteria seed data", () => {
  it("defines 6 INDUSTRY and 5 FINAL criteria, totalling exactly 100.00 each", () => {
    expect(EVALUATION_CRITERIA_SEED.filter((criterion) => criterion.evaluationType === "INDUSTRY")).toHaveLength(6);
    expect(EVALUATION_CRITERIA_SEED.filter((criterion) => criterion.evaluationType === "FINAL")).toHaveLength(5);
    expect(totalsByType(EVALUATION_CRITERIA_SEED)).toEqual({ INDUSTRY: 10_000, FINAL: 10_000 });
    expect(() => assertSeedTotals(EVALUATION_CRITERIA_SEED)).not.toThrow();
  });

  it("uses unique type-prefixed codes", () => {
    const codes = EVALUATION_CRITERIA_SEED.map((criterion) => criterion.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const criterion of EVALUATION_CRITERIA_SEED) {
      expect(criterion.code.startsWith(criterion.evaluationType === "INDUSTRY" ? "IND_" : "FIN_")).toBe(true);
    }
  });

  it("rejects totals other than 100.00, duplicate codes and malformed weights", () => {
    const broken: SeedCriterion[] = EVALUATION_CRITERIA_SEED.map((criterion) =>
      criterion.code === "FIN_PRESENTATION" ? { ...criterion, weight: "9.99" } : criterion,
    );
    expect(() => assertSeedTotals(broken)).toThrow(/FINAL weights total 99\.99/);
    expect(() => assertSeedTotals([...EVALUATION_CRITERIA_SEED, EVALUATION_CRITERIA_SEED[0]!])).toThrow(/Duplicate/);
    expect(() => totalsByType([{ ...EVALUATION_CRITERIA_SEED[0]!, weight: "25" }])).toThrow(/two decimals/);
  });
});
