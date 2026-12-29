import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { ALONE } from "./test.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

test("13.2 storytree's pnpm test runs its browser proofs alone", (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "test-lists-"));
  t.after(() => removeTemp(home));
  const run = spawnSync(process.execPath, ["--import", "tsx", "packages/repo-checks/src/door/test.mjs", "--only=map-renderer", "--scope"], { cwd: root, env: { ...process.env, STORYTREE_HOME: home }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const proof = "packages/map-renderer/src/map/desktop-renderer-smoke.test.ts";
  assert.ok(ALONE.includes(proof), ALONE.join(", "));
  assert.ok(run.stdout.split("\n").includes(`units: packages/map-renderer, ${proof}`), run.stdout);
});

test("13.2 · packages/session-management/src/hooks/hooks-recording.test.ts is an ALONE unit", () => {
  const proof = "packages/session-management/src/hooks/hooks-recording.test.ts";
  assert.ok(ALONE.includes(proof), ALONE.join(", "));
});

test("13.2 · apps/desktop/src/renderer/left-rail.test.ts is an ALONE unit", () => {
  const proof = "apps/desktop/src/renderer/left-rail.test.ts";
  assert.ok(ALONE.includes(proof), ALONE.join(", "));
});

test("13.2 · packages/sessions-list/src/view/row-detail-smoke.test.ts is an ALONE unit", () => {
  const proof = "packages/sessions-list/src/view/row-detail-smoke.test.ts";
  assert.ok(ALONE.includes(proof), ALONE.join(", "));
});

test("13.2 · factory/plugins/micks-dev-loop/src/code-review/review/review.test.ts is an ALONE unit", () => {
  const proof = "factory/plugins/micks-dev-loop/src/code-review/review/review.test.ts";
  assert.ok(ALONE.includes(proof), ALONE.join(", "));
});

test("13.2 · each of the twelve test files of the mutation report split by behaviour is an ALONE unit", () => {
  const names = ["planned-breaks", "reach", "unbroken-run", "test-run", "slot-wait", "brief-report", "edited", "story-sample", "kill", "kill-increment", "probe", "judging-order"];
  const proofs = names.map((name) => `factory/plugins/micks-dev-loop/src/code-review/mutation/${name}.test.ts`);
  assert.deepEqual(proofs.filter((proof) => !ALONE.includes(proof)), [], ALONE.join(", "));
});

test("13.2 · factory/plugins/micks-dev-loop/src/desktop-lag.test.mjs is an ALONE unit", () => {
  const proof = "factory/plugins/micks-dev-loop/src/desktop-lag.test.mjs";
  assert.ok(ALONE.includes(proof), ALONE.join(", "));
});

test("13.2 · factory/plugins/micks-dev-loop/src/code-review/weakening/weakening.test.ts is an ALONE unit", () => {
  const proof = "factory/plugins/micks-dev-loop/src/code-review/weakening/weakening.test.ts";
  assert.ok(ALONE.includes(proof), ALONE.join(", "));
});

test("13.3 storytree's pnpm test takes the run hold a plugin this computer names contributes, past its scope decision, and lets it go once its run has ended", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "test-hold-"));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const factory = path.join(dir, "factory");
  const plugin = path.join(factory, "plugins", "my-lock");
  const events = path.join(dir, "events");
  mkdirSync(home, { recursive: true });
  mkdirSync(plugin, { recursive: true });
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ factory, "parts-off": ["my-lock"], "stand-ins": { "my-lock": "my-lock" } }));
  writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ name: "my-lock", storytree: { interface: 1, runHolds: [{ from: "./holds", export: "runHolds" }] }, exports: { "./holds": "./holds.cjs" } }));
  writeFileSync(path.join(plugin, "holds.cjs"), `const { appendFileSync } = require("node:fs"); const log = ${JSON.stringify(events)};
exports.runHolds = [{ name: "my lock", take: async ({ what }) => (appendFileSync(log, "take for " + what + "\\n"), () => appendFileSync(log, "release\\n")) }];`);
  const file = path.join(dir, "held.test.mjs");
  writeFileSync(file, `import { appendFileSync } from "node:fs"; import { test } from "node:test";
test("runs under the hold", () => appendFileSync(${JSON.stringify(events)}, "test\\n"));`);
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_TEST_PG_URL: "postgres://unused" };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const run = (...args) => spawnSync(process.execPath, ["--import", "tsx", "packages/repo-checks/src/door/test.mjs", ...args], { cwd: root, env, encoding: "utf8" });

  const asked = run("--help");
  assert.equal(asked.status, 0, asked.stderr);
  const ran = run(file);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(readFileSync(events, "utf8"), "take for pnpm test\ntest\nrelease\n", "taken once, by the run and not by asking its usage, around its tests");
});
