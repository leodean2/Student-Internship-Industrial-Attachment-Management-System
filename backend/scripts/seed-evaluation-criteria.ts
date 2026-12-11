import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { resolve } from "node:path";
import { createPrismaClient } from "../src/infrastructure/prisma";
import { prismaTxRunner } from "../src/infrastructure/transaction";
import { DryRunRollback, seedEvaluationCriteria } from "../src/modules/evaluation-criterion/evaluation-criteria.seed";

config({ path: resolve(process.cwd(), ".env") });

async function main(): Promise<void> {
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) throw new Error("TEST_DATABASE_URL is required.");
  if (process.env.NEON_BRANCH !== "test") throw new Error("Refusing to seed unless NEON_BRANCH is 'test'.");

  const connection = new URL(raw);
  if (decodeURIComponent(connection.pathname.slice(1)) !== "test_db" || connection.hostname.includes("-pooler")) {
    throw new Error("Refusing to seed: TEST_DATABASE_URL must be a direct connection to test_db.");
  }

  const commit = process.argv.includes("--execute");
  connection.searchParams.set("application_name", "seed-evaluation-criteria");
  const db = createPrismaClient({ adapter: new PrismaPg({ connectionString: connection.toString() }) });
  try {
    try {
      const result = await seedEvaluationCriteria(prismaTxRunner(db, { maxWait: 15_000, timeout: 30_000 }), { commit });
      console.log(JSON.stringify({ mode: "executed", created: result.created, unchanged: result.unchanged }));
    } catch (error) {
      if (error instanceof DryRunRollback) {
        console.log(JSON.stringify({ mode: "dry-run", wouldCreate: error.result.created, unchanged: error.result.unchanged }));
        return;
      }
      throw error;
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
