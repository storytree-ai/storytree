import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type PlaywrightTestConfig } from "@playwright/test";

import { fallbackChromium, launchPlan } from "../browser/index.ts";

export { expect, test } from "@playwright/test";

export interface BrowserTestSettings {
  readonly testDir: string;
  readonly output: string;
  readonly results?: string;
  readonly pictures?: string;
}

export function browserTests({ testDir, output, results, pictures }: BrowserTestSettings): PlaywrightTestConfig {
  const { options } = launchPlan(undefined, { softwareGL: true });
  const installed = fallbackChromium(options, chromium.executablePath());
  return {
    testDir,
    outputDir: output,
    testMatch: "**/*.browser.test.ts",
    retries: 0,
    updateSnapshots: "none",
    use: { launchOptions: installed === undefined ? options : { ...options, executablePath: installed }, trace: "retain-on-failure" },
    ...(pictures === undefined ? {} : { snapshotPathTemplate: path.join(pictures, "{platform}", "{testFilePath}", "{arg}{ext}") }),
    ...(results === undefined ? {} : { reporter: [[fileURLToPath(new URL("../door/health-reporter.ts", import.meta.url)), { outputFile: results }]] }),
  };
}
