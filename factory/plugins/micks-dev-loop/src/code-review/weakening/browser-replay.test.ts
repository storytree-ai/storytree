import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import "../testing/no-host-factory.js";
import { weakeningReport, type TestRun } from "../index.js";

const EDITED = "packages/demo/src/title.browser.test.ts";
const DELETED = "packages/demo/src/help.browser.test.ts";
const MOVED_FROM = "packages/demo/src/zoom.browser.test.ts";
const MOVED_TO = "packages/demo/src/map/zoom.browser.test.ts";
const NODE_TEST = "packages/demo/src/open-browser.test.ts";
const OUT_FROM = "packages/demo/src/pan.browser.test.ts";
const OUT_TO = "packages/demo/src/pan.test.ts";
const IN_FROM = "packages/demo/src/tilt.test.ts";
const IN_TO = "packages/demo/src/tilt.browser.test.ts";

const browser = (...tests: string[]): string => ["import { expect, test } from \"@playwright/test\";", ...tests].join("\n") + "\n";
const TITLED = browser("test(\"3.1 · titles the map\", async ({ page }) => { expect(await page.title()).toBe(\"Map\"); });");
const HELP = browser("test(\"3.2 · opens help\", async ({ page }) => { expect(await page.locator(\"dialog\").count()).toBe(1); });");
const ZOOM = browser("test(\"3.3 · zooms in\", async ({ page }) => { expect(await page.evaluate(\"zoom\")).toBe(2); });");
const PAN = browser("test(\"3.5 · pans east\", async ({ page }) => { expect(await page.evaluate(\"east\")).toBe(40); });");
const TILT = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "test(\"3.6 · tilts to the horizon\", () => { assert.equal(tilt(), 90); });",
].join("\n") + "\n";
const OPENS = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "test(\"3.4 · names the browser it opens\", () => { assert.equal(opener(), \"xdg-open\"); });",
].join("\n") + "\n";

function write(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

function checkout(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-browser-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, {
    "packages/demo/package.json": JSON.stringify({ name: "@t/demo", type: "module" }),
    [EDITED]: TITLED,
    [DELETED]: HELP,
    [MOVED_FROM]: ZOOM,
    [NODE_TEST]: OPENS,
    [OUT_FROM]: PAN,
    [IN_FROM]: TILT,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const base = git("rev-parse", "HEAD").trim();
  mkdirSync(dirname(join(dir, MOVED_TO)), { recursive: true });
  git("mv", MOVED_FROM, MOVED_TO);
  git("mv", OUT_FROM, OUT_TO);
  git("mv", IN_FROM, IN_TO);
  write(dir, { [EDITED]: TITLED.replace("toBe(\"Map\")", "toBe(\"Globe\")") });
  rmSync(join(dir, DELETED));
  rmSync(join(dir, NODE_TEST));
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

test("25.32 · an edited, a moved and a deleted *.browser.test.ts file, and one renamed from or to that ending, are each listed as not replayed, on Playwright's runner, with no run and no fails-on-change weakening, their scanned weakenings still listed, while a deleted open-browser.test.ts is replayed", async () => {
  const { dir, base } = checkout();
  const ran: string[] = [];
  const run: TestRun = async (_root, tests) => {
    ran.push(...tests);
    return { passed: false, ms: 1, failing: [] };
  };
  try {
    const report = await weakeningReport(dir, base, { run, now: () => 0 });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual([...new Set(ran)], [NODE_TEST]);
    assert.deepEqual(report.notRun.map(({ file }) => file).sort(), [DELETED, MOVED_TO, OUT_TO, IN_TO, EDITED]);
    for (const { file, why } of report.notRun) assert.match(why, /runs on Playwright's runner, which the replay does not start/, file);
    assert.equal(report.replayed, 1);
    assert.deepEqual(report.passed, []);
    assert.deepEqual(report.weakenings.map(({ file, kind, test: title }) => ({ file, kind, title })), [
      { file: DELETED, kind: "deleted", title: "3.2 · opens help" },
      { file: NODE_TEST, kind: "fails-on-change", title: "" },
      { file: NODE_TEST, kind: "deleted", title: "3.4 · names the browser it opens" },
      { file: EDITED, kind: "re-pinned", title: "3.1 · titles the map" },
    ]);
  } finally {
    await removeTemp(dir);
  }
});
