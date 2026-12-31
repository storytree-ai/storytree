import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { scaled } from "@storytree/test-waits";

const folder = path.resolve(import.meta.dirname, "../..");

const MAIN = ["browserProcess", "buildFolder", "captureOutput", "closeBrowser", "contactSheet", "experimentalAppWindow", "fallbackChromium", "installedChromium",
  "launch", "launchFailure", "launchPlan", "loadPlaywright", "outputFolder", "pageErrors", "pageStorage", "withCapture"];

test("1.1 · the package has three entries, each a file of its front door, and each hands out exactly its agreed functions", async () => {
  const manifest = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8"));
  assert.deepEqual(manifest.exports, { ".": "./src/door/index.ts", "./runner": "./src/door/runner.ts", "./health-reporter": "./src/door/health-reporter.ts" });
  const handedOut = async (entry: () => Promise<object>) => Object.entries(await entry()).map(([name, value]) => `${name}: ${typeof value}`).sort();
  assert.deepEqual(await handedOut(() => import("@storytree/browser-pictures")), MAIN.map(name => `${name}: function`).sort());
  assert.deepEqual(await handedOut(() => import("@storytree/browser-pictures/runner")), ["browserTestCommand: function", "browserTests: function", "expect: function", "test: function"]);
  assert.deepEqual(await handedOut(() => import("@storytree/browser-pictures/health-reporter")), ["default: function"]);
});

function runnerModulesLoadedBy(entry: string): string[] {
  const script = `
import { createRequire, registerHooks } from "node:module";
const seen = [];
registerHooks({ resolve(specifier, context, next) { const resolved = next(specifier, context); seen.push(resolved.url); return resolved; } });
await import(${JSON.stringify(entry)});
process.stdout.write(JSON.stringify([...seen, ...Object.keys(createRequire(process.cwd() + "/probe.js").cache)]));
`;
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: folder, encoding: "utf8", timeout: scaled(60_000) });
  assert.equal(child.status, 0, `importing ${entry} failed: ${child.error?.message ?? child.stderr}`);
  return (JSON.parse(child.stdout) as string[]).filter(loaded => /node_modules[\\/](?:@playwright[\\/]test|playwright)[\\/]/.test(loaded));
}

test("1.2 · a process that imports the main entry loads nothing of Playwright's test runner, which importing the runner entry does load", () => {
  assert.deepEqual(runnerModulesLoadedBy("@storytree/browser-pictures"), []);
  assert.notDeepEqual(runnerModulesLoadedBy("@storytree/browser-pictures/runner"), [], "the probe sees the test runner when it is loaded");
});
