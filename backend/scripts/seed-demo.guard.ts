import { checkPassword } from "../src/modules/auth/password-policy";

export interface DemoGuardEnv {
  NODE_ENV?: string;
  DEMO_SEED_CONFIRM?: string;
  DEMO_SEED_ALLOWED_DATABASES?: string;
  DEMO_PASSWORD?: string;
  DATABASE_URL?: string;
}

export function validateDemoSeedGuard(env: DemoGuardEnv, operation: "seed" | "remove" = "seed"): string | null {
  if (env.NODE_ENV === "production") return "Refusing demo operation in production.";
  if (env.DEMO_SEED_CONFIRM !== "yes") return "Set DEMO_SEED_CONFIRM=yes.";
  if (operation === "seed") {
    if (!env.DEMO_PASSWORD) return "DEMO_PASSWORD is required.";
    if (!checkPassword(env.DEMO_PASSWORD).ok) return "DEMO_PASSWORD does not meet the password policy.";
  }
  if (!env.DATABASE_URL) return "DATABASE_URL is required.";
  if (!env.DEMO_SEED_ALLOWED_DATABASES?.trim()) return "DEMO_SEED_ALLOWED_DATABASES is required.";
  let databaseName = "";
  try {
    databaseName = decodeURIComponent(new URL(env.DATABASE_URL).pathname.slice(1));
  } catch {
    return "DATABASE_URL is not a valid URL.";
  }
  const allowed = env.DEMO_SEED_ALLOWED_DATABASES.split(",").map((value) => value.trim()).filter(Boolean);
  if (!allowed.includes(databaseName)) return "DATABASE_URL database is not allow-listed.";
  if (operation === "seed" && databaseName === "test_db") {
    return "Demo seeding must use a separate demo database, never test_db.";
  }
  return null;
}
