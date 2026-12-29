import { describe, expect, it } from "vitest";
import { actionsFor } from "./applications";

describe("actionsFor", () => {
  it("offers edit and submit only for drafts", () => {
    expect(actionsFor("DRAFT")).toEqual({ acknowledge: false, edit: true, submit: true, cancel: true });
    expect(actionsFor("SUBMITTED").submit).toBe(false);
  });
  it("offers acknowledge only for admin-created applications", () => {
    expect(actionsFor("ADMIN_CREATED")).toMatchObject({ acknowledge: true, submit: false });
  });
  it("offers nothing after organization involvement or closure", () => {
    for (const status of ["CLAIMED", "ACCEPTED", "REJECTED", "DECLINED", "CANCELLED"] as const) {
      expect(actionsFor(status)).toEqual({ acknowledge: false, edit: false, submit: false, cancel: false });
    }
  });
});
