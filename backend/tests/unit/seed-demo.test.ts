import { describe, expect, it } from "vitest";
import { validateDemoSeedGuard } from "../../scripts/seed-demo.guard";

const base = {
  NODE_ENV: "test",
  DEMO_SEED_CONFIRM: "yes",
  DEMO_PASSWORD: "demo-password-123",
  DEMO_SEED_ALLOWED_DATABASES: "test_db, demo_db",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/test_db",
};

describe("demo seed guards", () => {
  it("accepts an explicitly confirmed disposable database", () => {
    expect(validateDemoSeedGuard(base)).toBeNull();
  });
  it("rejects production and missing confirmation", () => {
    expect(validateDemoSeedGuard({ ...base, NODE_ENV: "production" })).toContain("production");
    expect(validateDemoSeedGuard({ ...base, DEMO_SEED_CONFIRM: "" })).toContain("DEMO_SEED_CONFIRM");
  });
  it("rejects missing or weak password and unlisted database", () => {
    expect(validateDemoSeedGuard({ ...base, DEMO_PASSWORD: "short" })).toContain("password policy");
    expect(validateDemoSeedGuard({ ...base, DATABASE_URL: "postgresql://user:pass@localhost:5432/prod_db" })).toContain("allow-listed");
  });
});
