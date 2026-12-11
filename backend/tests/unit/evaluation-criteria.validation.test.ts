import { describe, expect, it } from "vitest";
import {
  evaluationTypeSchema,
  formatHundredths,
  replaceSetBodySchema,
  toHundredths,
} from "../../src/modules/evaluation-criterion/evaluation-criteria.validation";

const valid = [
  { code: "IND_A", name: "First criterion", weight: "60.00" },
  { code: "IND_B", name: "Second criterion", weight: "40" },
];

describe("evaluation criteria validation", () => {
  it("accepts sets totalling exactly 100.00", () => {
    expect(replaceSetBodySchema.safeParse({ criteria: valid }).success).toBe(true);
    expect(
      replaceSetBodySchema.safeParse({
        criteria: [
          { code: "IND_A", name: "First criterion", weight: "33.33" },
          { code: "IND_B", name: "Second criterion", weight: "33.3" },
          { code: "IND_C", name: "Third criterion", weight: "33.37" },
        ],
      }).success,
    ).toBe(true);
  });

  it("rejects invalid totals, duplicate codes, malformed fields, and extra keys", () => {
    expect(replaceSetBodySchema.safeParse({ criteria: [{ ...valid[0]!, weight: "60.00" }, { ...valid[1]!, weight: "39.99" }] }).success).toBe(false);
    expect(replaceSetBodySchema.safeParse({ criteria: [{ ...valid[0]!, weight: "50" }, { ...valid[0]!, weight: "50" }] }).success).toBe(false);
    for (const weight of ["0", "-5", "25.123", "abc", "100.01", ""]) {
      expect(replaceSetBodySchema.safeParse({ criteria: [{ ...valid[0]!, weight }] }).success).toBe(false);
    }
    expect(replaceSetBodySchema.safeParse({ criteria: [] }).success).toBe(false);
    expect(replaceSetBodySchema.safeParse({ criteria: valid, extra: true }).success).toBe(false);
  });

  it("validates evaluation types and converts decimal weights without floating-point arithmetic", () => {
    expect(evaluationTypeSchema.safeParse("INDUSTRY").success).toBe(true);
    expect(evaluationTypeSchema.safeParse("MIDTERM").success).toBe(false);
    expect(toHundredths("33.3")).toBe(3330);
    expect(toHundredths("0.07")).toBe(7);
    expect(formatHundredths(7)).toBe("0.07");
    expect(formatHundredths(10_000)).toBe("100.00");
  });
});
