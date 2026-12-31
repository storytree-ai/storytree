import { createRequire } from "node:module";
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

export interface BrowserTestRun {
  readonly root: string;
  readonly files: readonly string[];
  readonly output: string;
  readonly results?: string;
  readonly timeoutMs?: number;
  readonly titles?: readonly string[];
  readonly reporters?: readonly string[];
}

export function browserTestCommand(run: BrowserTestRun): { args: string[]; env: Record<string, string> } {
  const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
  const config = fileURLToPath(new URL("./playwright.config.ts", import.meta.url));
  const against = (file: string) => path.resolve(run.root, file);
  const placed = { ...run, output: against(run.output), ...(run.results === undefined ? {} : { results: against(run.results) }) };
  return { args: [cli, "test", "-c", config, "--pass-with-no-tests"], env: { STORYTREE_BROWSER_RUN: JSON.stringify(placed) } };
}
