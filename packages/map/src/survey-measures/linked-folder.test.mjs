import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const PROGRAM = "packages/map/src/survey-measures/benchmark.ts";

const temp = mkdtempSync(path.join(tmpdir(), "linked-survey-"));
const linked = path.join(temp, "linked");
symlinkSync(ROOT, linked, "junction");
after(async () => {
  unlinkSync(linked);
  await removeTemp(temp);
});

const home = path.join(temp, "home");
const ownEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GIT_|STORYTREE_|NODE_TEST_CONTEXT$)/i.test(name)));
const env = { ...ownEnv, HOME: home, USERPROFILE: home, STORYTREE_HOME: path.join(home, ".storytree"), GIT_CONFIG_NOSYSTEM: "1" };

const surveyed = path.join(temp, "surveyed");
for (const [file, text] of Object.entries({
  "package.json": '{ "name": "fixture", "private": true }\n',
  "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
  "packages/shop/package.json": '{ "name": "@fixture/shop", "type": "module" }\n',
  "packages/shop/src/value.ts": "export function value(x: number): number {\n  return x > 0 ? x : -x;\n}\n",
})) {
  mkdirSync(path.dirname(path.join(surveyed, file)), { recursive: true });
  writeFileSync(path.join(surveyed, file), text);
}
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: surveyed, env });
execFileSync("git", ["add", "-A"], { cwd: surveyed, env });

const treeFile = path.join(temp, "tree.json");
writeFileSync(treeFile, JSON.stringify({ arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-shop", title: "1 · Value" }] }] }));

function start(folder) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), path.join(folder, PROGRAM), surveyed, treeFile], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function reading({ status, stdout, stderr }) {
  if (stdout === "") return { status, stderr, survey: "nothing printed" };
  const { stories, ...measured } = JSON.parse(stdout);
  return { status, stderr, survey: { stories, ...Object.fromEntries(Object.entries(measured).map(([name, value]) => [name, (name === "cpu" ? Number.isFinite(value) && value >= 0 : value > 0) ? "measured" : value])) } };
}

test("10.3 · survey-measures/benchmark.ts started through a linked folder surveys the folder and prints its reading, as by its real path", async () => {
  const [real, through] = await Promise.all([start(ROOT), start(linked)]);
  assert.deepEqual(reading(real), { status: 0, stderr: "", survey: { stories: 1, wall: "measured", cpu: "measured", peak: "measured" } }, real.stdout + real.stderr);
  assert.deepEqual(reading(through), reading(real));
});
