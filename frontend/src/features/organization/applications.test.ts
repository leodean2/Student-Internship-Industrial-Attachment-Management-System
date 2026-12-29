import { describe, expect, it } from "vitest";
import { acceptDateIssue, orgActionsFor } from "./applications";

describe("orgActionsFor", () => {
  it("offers claim only for approved applications", () => {
    expect(orgActionsFor("APPROVED", false)).toEqual({ claim: true, decide: false });
  });
  it("offers decisions only to the claiming supervisor", () => {
    expect(orgActionsFor("CLAIMED", true)).toEqual({ claim: false, decide: true });
    expect(orgActionsFor("CLAIMED", false)).toEqual({ claim: false, decide: false });
  });
});

describe("acceptDateIssue", () => {
  it("requires both dates and an end after the start", () => {
    expect(acceptDateIssue("", "2027-03-01")).toMatch(/both/);
    expect(acceptDateIssue("2027-03-01", "2027-03-01")).toMatch(/after/);
    expect(acceptDateIssue("2027-03-01", "2027-06-01")).toBeNull();
  });
});
