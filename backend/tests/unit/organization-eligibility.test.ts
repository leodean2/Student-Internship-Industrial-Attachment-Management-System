import { describe, expect, it } from "vitest";
import { OrganizationStatus } from "@prisma/client";
import { canAcceptApplications, canReceiveSupervisorInvitation } from "../../src/modules/organization/organization-eligibility";

const at = (status: OrganizationStatus) => ({ status });

describe("organization eligibility", () => {
  it("covers exactly the five known statuses, so a new status forces a decision here", () => {
    expect(Object.values(OrganizationStatus).sort()).toEqual(
      ["ACTIVE", "APPROVED", "PROPOSED", "REJECTED", "SUSPENDED"],
    );
  });

  it("accepts applications only when ACTIVE", () => {
    expect(canAcceptApplications(at("ACTIVE"))).toBe(true);
    for (const status of ["PROPOSED", "APPROVED", "REJECTED", "SUSPENDED"] as const) {
      expect(canAcceptApplications(at(status))).toBe(false);
    }
  });

  it("allows supervisor invitations only when APPROVED or ACTIVE", () => {
    expect(canReceiveSupervisorInvitation(at("APPROVED"))).toBe(true);
    expect(canReceiveSupervisorInvitation(at("ACTIVE"))).toBe(true);
    for (const status of ["PROPOSED", "REJECTED", "SUSPENDED"] as const) {
      expect(canReceiveSupervisorInvitation(at(status))).toBe(false);
    }
  });
});
