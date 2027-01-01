import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import pg from "pg";

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
config({ path: resolve(backendRoot, ".env") });

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("TEST_DATABASE_URL is required for verified integration tests.");
if (process.env.OUTBOX_TEST_DB_DISPOSABLE !== "true") {
  throw new Error("Set OUTBOX_TEST_DB_DISPOSABLE=true to confirm the integration database is disposable.");
}
if (process.env.NEON_BRANCH !== "test") {
  throw new Error("Refusing verified integration tests unless NEON_BRANCH=test.");
}

const databaseUrl = new URL(connectionString);
if (decodeURIComponent(databaseUrl.pathname.slice(1)) !== "test_db") {
  throw new Error("Refusing verified integration tests outside the test_db database.");
}
if (databaseUrl.hostname.includes("-pooler")) {
  throw new Error("Use a direct TEST_DATABASE_URL for PostgreSQL integration tests.");
}

// ── Pre-flight: stray outbox rows and job runs ───────────────────────────────
// Checks for leftover email_outbox rows and outbox-worker job_runs before
// any test file is loaded. Either condition causes the outbox suites to fail
// with a confusing "empty table" precondition message. We catch it here and
// print a clear diagnosis so it can be fixed in seconds.
//
// When a filter is active and doesn't match "outbox", the outbox suites won't
// run so a dirty table won't cause failures. In that case we warn and continue
// rather than blocking the filtered run entirely.
{
  const testFiltersEarly = process.argv.slice(2);
  const filterMatchesOutbox =
    testFiltersEarly.length === 0 ||
    testFiltersEarly.some((f) => f.toLowerCase().includes("outbox"));

  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const { rows: outboxRows } = await client.query(`
      SELECT id, "templateType", status, attempts, "createdAt"
      FROM email_outbox
      ORDER BY "createdAt", id
    `);
    const { rows: jobRows } = await client.query(`
      SELECT id, status, "startedAt"
      FROM job_runs
      WHERE "jobName" = 'outbox-worker'
      ORDER BY "startedAt", id
    `);
    const { rows: evaluationCriteriaRows } = await client.query(`
      SELECT types.type AS "evaluationType",
             count(criteria.id)::int AS "activeCount",
             COALESCE(sum(criteria.weight), 0)::numeric(10, 2)::text AS total
      FROM (VALUES ('INDUSTRY'), ('FINAL')) AS types(type)
      LEFT JOIN evaluation_criteria criteria
        ON criteria."evaluationType"::text = types.type
       AND criteria."isActive" = true
      GROUP BY types.type
      ORDER BY types.type
    `);

    const invalidCriteria = evaluationCriteriaRows.filter(
      (row) => row.activeCount === 0 || Number(row.total) !== 100,
    );
    if (invalidCriteria.length > 0) {
      for (const row of invalidCriteria) {
        console.error(
          `Pre-flight failed: active ${row.evaluationType} evaluation criteria total is ${row.total} ` +
          `(${row.activeCount} active); expected 100.00.`,
        );
      }
      throw new Error("Verified integration pre-flight found invalid active evaluation criteria.");
    }

    if (outboxRows.length > 0 || jobRows.length > 0) {
      const header = filterMatchesOutbox
        ? "Pre-flight failed: test_db is not clean. The outbox suites require both tables to be empty.\n"
        : "Pre-flight warning: test_db has stale rows, but the active filter skips the outbox suites.\n";

      (filterMatchesOutbox ? console.error : console.warn)(header);

      if (outboxRows.length > 0) {
        console.error(`  email_outbox: ${outboxRows.length} row(s)`);
        for (const r of outboxRows) {
          console.error(
            `    id=${r.id}  type=${r.templateType}  status=${r.status}` +
            `  attempts=${r.attempts}  createdAt=${r.createdAt.toISOString()}`,
          );
        }
      }
      if (jobRows.length > 0) {
        console.error(`  job_runs (outbox-worker): ${jobRows.length} row(s)`);
        for (const r of jobRows) {
          console.error(
            `    id=${r.id}  status=${r.status}  startedAt=${r.startedAt.toISOString()}`,
          );
        }
      }

      if (filterMatchesOutbox) {
        console.error("\nReview and clean the stale rows before re-running.");
        throw new Error("Verified integration pre-flight found outbox data or outbox-worker job runs.");
      } else {
        console.warn("\nReview and clean the stale rows before an unfiltered run.");
      }
    }
  } finally {
    await client.end();
  }
}
// ── End pre-flight ───────────────────────────────────────────────────────────

for (const name of [
  "RUN_EMAIL_OUTBOX_INTEGRATION",
  "RUN_PASSWORD_RESET_INTEGRATION",
  "RUN_STUDENT_REGISTRATION_CLEANUP_INTEGRATION",
  "RUN_ACCOUNT_DEACTIVATION_INTEGRATION",
  "RUN_INVITATION_MANAGEMENT_INTEGRATION",
  "RUN_ORGANIZATION_INTEGRATION",
  "RUN_EVALUATION_CRITERIA_INTEGRATION",
  "RUN_APPLICATION_LIFECYCLE_INTEGRATION",
  "RUN_ATTACHMENT_LIFECYCLE_INTEGRATION",
  "RUN_ATTACHMENT_TERMINATION_INTEGRATION",
  "RUN_WEEKLY_LOG_INTEGRATION",
  "RUN_SUPERVISOR_ATTACHMENT_INTEGRATION",
  "RUN_SUPERVISION_VISIT_INTEGRATION",
  "RUN_EVALUATION_WORKFLOW_INTEGRATION",
  "RUN_NOTIFICATION_INTEGRATION",
  "RUN_DOCUMENT_INTEGRATION",
  "RUN_DOCUMENT_SWEEP_INTEGRATION",
  "RUN_DASHBOARD_INTEGRATION",
  "RUN_CORRECTION_INTEGRATION",
]) {
  process.env[name] = "true";
}

const reportDir = mkdtempSync(resolve(tmpdir(), "student-integration-report-"));
const reportPath = resolve(reportDir, "integration-report.json");
const vitestPath = resolve(backendRoot, "node_modules", "vitest", "vitest.mjs");
const assertPath = resolve(backendRoot, "scripts", "assert-no-skipped.mjs");
const testFilters = process.argv.slice(2);

try {
  const testResult = spawnSync(
    process.execPath,
    [
      vitestPath,
      "run",
      ...testFilters,
      "--config",
      "vitest.integration.config.mts",
      "--no-file-parallelism",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${reportPath}`,
    ],
    { cwd: backendRoot, env: process.env, stdio: "inherit" },
  );
  if (testResult.error) throw testResult.error;

  const assertion = spawnSync(process.execPath, [assertPath, reportPath], {
    cwd: backendRoot,
    stdio: "inherit",
  });
  if (assertion.error) throw assertion.error;

  process.exitCode = testResult.status || assertion.status || 0;
} finally {
  rmSync(reportDir, { recursive: true, force: true });
}
