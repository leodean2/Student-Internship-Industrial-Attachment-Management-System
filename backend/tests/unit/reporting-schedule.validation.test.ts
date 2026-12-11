import { describe, expect, it } from "vitest";
import { updateBodySchema } from "../../src/modules/reporting-schedule/reporting-schedule.validation";

describe("reporting schedule validation", () => {
  it("accepts nonnegative offsets up to 365 days", () => {
    for (const value of [0, 30, 365]) {
      expect(updateBodySchema.safeParse({ submissionDeadlineOffsetDays: value }).success).toBe(true);
    }
  });

  it("rejects negative, fractional, over-limit, and unknown fields", () => {
    for (const value of [-1, 1.5, 366, "2"]) {
      expect(updateBodySchema.safeParse({ submissionDeadlineOffsetDays: value }).success).toBe(false);
    }
    expect(updateBodySchema.safeParse({ submissionDeadlineOffsetDays: 2, extra: 1 }).success).toBe(false);
  });
});
