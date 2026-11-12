// @ts-check
/** @type {import('@stryker-mutator/core').PartialStrykerOptions} */
const config = {
  // Runner
  testRunner: "vitest",
  vitest: {
    configFile: "vitest.config.mts",
  },

  // Use "all" coverage instead of "perTest" -- perTest is broken on Vitest 5 (stryker-js#6210)
  coverageAnalysis: "all",

  // What to mutate -- logic only; skip entry points, type declarations, scripts
  mutate: [
    "src/**/*.ts",
    "!src/server.ts",
    "!src/worker.ts",
    "!src/cleanup.ts",
    "!src/app.ts",
    "!src/scripts/**/*.ts",
    "!src/types/**/*.ts",
    "!src/config/**/*.ts",
  ],

  // TypeScript via ts-node (Stryker instruments before compilation)
  plugins: ["@stryker-mutator/vitest-runner"],

  // Reporters
  reporters: ["html", "clear-text", "progress"],
  htmlReporter: { fileName: "reports/mutation/index.html" },

  // Thresholds -- break CI if score drops below these
  thresholds: { high: 80, low: 60, break: 50 },

  // Parallelism -- keep low to avoid OOM during the run
  concurrency: 2,

  // Incremental mode -- cache results between runs
  incremental: true,
  incrementalFile: "reports/mutation/.stryker-incremental.json",
};

export default config;
