import path from "node:path";
import { fileURLToPath } from "node:url";

import type { PlaywrightTestConfig, ReporterDescription } from "@playwright/test";

import { browserTests, type BrowserTestRun } from "./index.ts";

const { root, files, output, results, timeoutMs, titles, reporters = [] } = JSON.parse(process.env.STORYTREE_BROWSER_RUN!) as BrowserTestRun;
process.env.CAPTURE_CHANNEL ??= "chrome";
const shared = browserTests({ testDir: root, output, ...(results === undefined ? {} : { results }) });
const listed = files.map(file => path.resolve(root, file));
const picker: ReporterDescription[] = titles?.length ? [[fileURLToPath(new URL("./title-picker.ts", import.meta.url)), { titles }]] : [];

export default {
  ...shared,
  respectGitIgnore: true,
  testMatch: listed.map(file => new RegExp(`^${file.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`)),
  reporter: [...picker, ["line"], ...((shared.reporter ?? []) as ReporterDescription[]).map(([reporter, options]): ReporterDescription => [reporter, { ...options, files: listed }]), ...reporters.map(reporter => [reporter] as [string])],
  ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
} satisfies PlaywrightTestConfig;
