import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig } from "@playwright/test";

if (process.env.TEST_WORKER_INDEX === undefined) console.log(`TRIAL playwright=${createRequire(import.meta.url)("@playwright/test/package.json").version} from @playwright/test`);
export default defineConfig({
  testDir: "./runner", testMatch: "**/*.pw.ts", timeout: Number(process.env.TRIAL_LIMIT ?? 60_000), retries: 0, workers: 1, fullyParallel: false,
  outputDir: process.env.TRIAL_OUT ?? "./.results",
  snapshotPathTemplate: "{testDir}/pictures/{arg}{ext}",
  reporter: process.env.TRIAL_ADAPTER ? [["list"], ["./health-reporter.ts", { outputFile: process.env.TRIAL_JUNIT }]] : process.env.TRIAL_JUNIT ? [["list"], ["junit", { outputFile: process.env.TRIAL_JUNIT, addFileAttribute: true, fileRoot: path.join(import.meta.dirname, "../..") }]] : [["list"]],
  use: { channel: "chrome", headless: true, trace: "off", video: "off", screenshot: "off" },
});
