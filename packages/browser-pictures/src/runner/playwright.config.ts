import path from "node:path";

import type { PlaywrightTestConfig, ReporterDescription } from "@playwright/test";

import { browserTests, type BrowserTestRun } from "./index.ts";

const { root, files, output, results, timeoutMs, titles, reporters = [] } = JSON.parse(process.env.STORYTREE_BROWSER_RUN!) as BrowserTestRun;
process.env.CAPTURE_CHANNEL ??= "chrome";
const shared = browserTests({ testDir: root, output, ...(results === undefined ? {} : { results }) });

export default {
  ...shared,
  respectGitIgnore: true,
  testMatch: files.map(file => new RegExp(`^${path.resolve(root, file).replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`)),
  reporter: [["line"], ...(shared.reporter ?? []) as ReporterDescription[], ...reporters.map(reporter => [reporter] as [string])],
  ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  ...(titles?.length ? { grep: titles.map(title => new RegExp(title.replace(/^\^/, "(?:^| )"))) } : {}),
} satisfies PlaywrightTestConfig;
