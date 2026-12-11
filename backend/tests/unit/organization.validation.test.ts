import { describe, expect, it } from "vitest";
import {
  createBodySchema,
  listQuerySchema,
  rejectBodySchema,
  suspendBodySchema,
} from "../../src/modules/organization/organization.validation";

describe("organization validation", () => {
  it("trims and validates organization names", () => {
    expect(createBodySchema.parse({ name: "  Example Ltd  " })).toEqual({ name: "Example Ltd" });
    expect(createBodySchema.safeParse({ name: " " }).success).toBe(false);
    expect(createBodySchema.safeParse({ name: "Valid Name", extra: true }).success).toBe(false);
  });

  it("defaults pagination and accepts only known lifecycle statuses", () => {
    expect(listQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(listQuerySchema.safeParse({ status: "PENDING" }).success).toBe(false);
    expect(listQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });

  it("requires nonblank, bounded reasons for rejection and suspension", () => {
    expect(rejectBodySchema.safeParse({ reason: "   " }).success).toBe(false);
    expect(rejectBodySchema.safeParse({ reason: "Needs documents" }).success).toBe(true);
    expect(suspendBodySchema.safeParse({ reason: " " }).success).toBe(false);
  });
});
