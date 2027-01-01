import { describe, expect, it } from "vitest";
import { periodLabel, periodStateLabel } from "./periods";

describe("weekly log periods helpers", () => {
  it("formats period and state labels", () => {
    expect(periodLabel(3)).toBe("Period 3");
    expect(periodStateLabel("NOT_WRITTEN")).toBe("Not written");
    expect(periodStateLabel("NEEDS_REVISION")).toBe("Needs revision");
  });
});
