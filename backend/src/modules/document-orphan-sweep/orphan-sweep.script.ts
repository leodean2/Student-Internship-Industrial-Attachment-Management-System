import { config as loadDotEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { createLogger } from "../../infrastructure/logger";
import { createPrismaClient } from "../../infrastructure/prisma";
import { prismaTxRunner } from "../../infrastructure/transaction";
import { PrismaAuditRepository } from "../audit/audit.repository";
import { R2ObjectStorage } from "../document/document.storage";
import { PrismaOrphanSweepRepository } from "./orphan-sweep.repository";
import { DocumentOrphanSweepService } from "./orphan-sweep.service";

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "UnknownError";
  const details = error as Error & {
    Code?: unknown;
    code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  const code =
    typeof details.Code === "string"
      ? details.Code
      : typeof details.code === "string"
        ? details.code
        : undefined;
  const status =
    typeof details.$metadata?.httpStatusCode === "number"
      ? details.$metadata.httpStatusCode
      : undefined;
  return [error.name, code, status].filter(Boolean).join(" ") || "Error";
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--execute")) {
    throw new Error("Usage: npm run sweep:document-storage [-- --execute]");
  }
  const execute = args[0] === "--execute";

  loadDotEnv();
  const bucket = process.env["R2_BUCKET_NAME"];
  const confirmBucket = process.env["DOCUMENT_SWEEP_CONFIRM_BUCKET"];
  if (execute && (!bucket || confirmBucket !== bucket)) {
    console.error("Refusing --execute: set DOCUMENT_SWEEP_CONFIRM_BUCKET to the exact configured bucket name.");
    process.exitCode = 1;
    return;
  }

  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) throw new Error("DATABASE_URL is required to run document storage cleanup.");
  const accountId = process.env["R2_ACCOUNT_ID"];
  const accessKeyId = process.env["R2_ACCESS_KEY_ID"];
  const secretAccessKey = process.env["R2_SECRET_ACCESS_KEY"];
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw new Error("R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME are required.");
  }

  const logger = createLogger(process.env["LOG_LEVEL"] ?? "info");
  const prisma = createPrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });

  try {
    const service = new DocumentOrphanSweepService({
      repo: new PrismaOrphanSweepRepository(),
      storage: new R2ObjectStorage({ accountId, accessKeyId, secretAccessKey, bucket }),
      audit: new PrismaAuditRepository(),
      runTx: prismaTxRunner(prisma),
      bucketName: bucket,
      confirmBucket,
      logger,
    });
    const result = execute ? await service.execute() : await service.preview();
    if (result.itemsFailed > 0) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(`Document storage orphan sweep failed: ${describeError(error)}`);
  process.exitCode = 1;
});
