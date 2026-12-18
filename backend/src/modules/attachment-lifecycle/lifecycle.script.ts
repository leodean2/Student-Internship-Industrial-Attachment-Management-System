import { config as loadDotEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { createLogger } from "../../infrastructure/logger";
import { createPrismaClient } from "../../infrastructure/prisma";
import { prismaTxRunner } from "../../infrastructure/transaction";
import { PrismaAuditRepository } from "../audit/audit.repository";
import { PrismaAttachmentLifecycleRepository } from "./lifecycle.repository";
import { AttachmentLifecycleService } from "./lifecycle.service";
import { PrismaNotificationRepository } from "../notification/notification.repository";
import { NotificationService } from "../notification/notification.service";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--execute")) {
    throw new Error("Usage: npm run lifecycle:attachments [-- --execute]");
  }
  const execute = args[0] === "--execute";

  loadDotEnv();
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) throw new Error("DATABASE_URL is required to run the attachment lifecycle job.");
  const logger = createLogger(process.env["LOG_LEVEL"] ?? "info");
  const prisma = createPrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
  const notifications = new NotificationService({ repo: new PrismaNotificationRepository() });

  try {
    const lifecycle = new AttachmentLifecycleService({
      repo: new PrismaAttachmentLifecycleRepository(),
      audit: new PrismaAuditRepository(),
      runTx: prismaTxRunner(prisma),
      logger,
      notifications,
    });
    if (execute) {
      const result = await lifecycle.run();
      if (result.itemsFailed > 0) process.exitCode = 1;
    } else {
      await lifecycle.preview();
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error("Attachment lifecycle job failed", error);
  process.exitCode = 1;
});
