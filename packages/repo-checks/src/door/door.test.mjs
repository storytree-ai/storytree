import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runNode } from "@storytree/test-waits";

import * as allocationRule from "./allocation-rule.ts";
import * as capabilityList from "./capability-list.mjs";
import * as captureRuns from "./capture-runs.mjs";
import * as checkOwnHealth from "./check-own-health.mjs";
import * as commentHatches from "./comment-hatches.mjs";
import * as coverageMap from "./coverage-map.mjs";
import * as evidenceCheck from "./evidence-check.mjs";
import * as gate from "./gate.mjs";
import * as heldStoryTests from "./held-story-tests.mjs";
import * as index from "./index.mjs";
import * as leakScan from "./leak-scan.mjs";
import * as libraryPilot from "./library-pilot.mjs";
import * as libraryReach from "./library-reach.mjs";
import * as libraryServer from "./library-server.mjs";
import * as lint from "./lint.mjs";
import * as lockfileAdditions from "./lockfile-additions.mjs";
import * as mountedParts from "./mounted-parts.mjs";
import * as packageRule from "./package-rule.ts";
import * as pushCheck from "./push-check.mjs";
import * as seedRecords from "./seed-records.mjs";
import * as startedDirectly from "./started-directly.mjs";
import * as testProgram from "./test.mjs";
import * as testRun from "./test-run.mjs";

const DOOR_MODULES = { "allocation-rule.ts": allocationRule, "capability-list.mjs": capabilityList, "capture-runs.mjs": captureRuns, "check-own-health.mjs": checkOwnHealth, "comment-hatches.mjs": commentHatches, "coverage-map.mjs": coverageMap, "evidence-check.mjs": evidenceCheck, "gate.mjs": gate, "held-story-tests.mjs": heldStoryTests, "index.mjs": index, "leak-scan.mjs": leakScan, "library-pilot.mjs": libraryPilot, "library-reach.mjs": libraryReach, "library-server.mjs": libraryServer, "lint.mjs": lint, "lockfile-additions.mjs": lockfileAdditions, "mounted-parts.mjs": mountedParts, "new-loops.mjs": () => import("./new-loops.mjs"), "package-rule.ts": packageRule, "push-check.mjs": pushCheck, "seed-records.mjs": seedRecords, "started-directly.mjs": startedDirectly, "test.mjs": testProgram, "test-run.mjs": testRun };
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SRC = "packages/repo-checks/src/";
const DOOR = `${SRC}door/`;
const NAMED = /packages\/repo-checks\/src\/[\w./-]*\w/g;

const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const readJson = (file) => JSON.parse(read(file));
const pathsIn = (text) => text.match(NAMED) ?? [];

function runLines(workflow) {
  const lines = read(workflow).split("\n");
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const bare = lines[i].trimStart();
    const body = bare.startsWith("- ") ? bare.slice(2) : bare;
    if (!body.startsWith("run:")) continue;
    const value = body.slice(4).trim();
    if (!/^[|>][+-]?$/.test(value)) {
      found.push(value);
      continue;
    }
    const indent = lines[i].length - bare.length;
    for (i++; i < lines.length && (lines[i].trim() === "" || lines[i].search(/\S/) > indent); i++) {
      if (!lines[i].trim().startsWith("#")) found.push(lines[i]);
    }
    i--;
  }
  return found.filter((line) => !line.trim().startsWith("#"));
}

function assertAtTheDoor(named) {
  assert.ok(named.length > 0, "the source names at least one repository check file");
  for (const { by, file } of named) {
    assert.ok(existsSync(path.join(ROOT, file)), `${by} names ${file}, which does not exist`);
    assert.ok(file.startsWith(DOOR), `${by} names ${file}, which is not under ${DOOR}`);
  }
}

test("13.8 · the package's exports and its gateSteps entry resolve to files that exist under src/door/", () => {
  const manifest = readJson("packages/repo-checks/package.json");
  const target = (name) => path.posix.join("packages/repo-checks", manifest.exports[name]);
  const named = Object.keys(manifest.exports).map((name) => ({ by: `export ${name}`, file: target(name) }));
  for (const { from } of manifest.storytree.gateSteps) {
    assert.ok(manifest.exports[from], `the gateSteps entry's from ${from} is an export`);
    named.push({ by: `gateSteps from ${from}`, file: target(from) });
  }
  assertAtTheDoor(named);
});

test("13.8 · every gate step's command names a door program that exists", async () => {
  const { gateSteps } = await import("./index.mjs");
  const named = gateSteps.flatMap((step) => pathsIn(step.command({ root: ROOT }).args.join(" ")).map((file) => ({ by: `gate step ${step.name}`, file })));
  assertAtTheDoor(named);
});

test("13.8 · every repository check file a root package.json script names is a door program that exists", () => {
  const { scripts } = readJson("package.json");
  const named = Object.entries(scripts).flatMap(([name, command]) => pathsIn(command).map((file) => ({ by: `script ${name}`, file })));
  assertAtTheDoor(named);
});

test("13.8 · every repository check file a CI workflow run line names is a door program that exists", () => {
  const workflows = readdirSync(path.join(ROOT, ".github/workflows")).filter((name) => name.endsWith(".yml"));
  const named = workflows.flatMap((name) => runLines(`.github/workflows/${name}`).flatMap((line) => pathsIn(line).map((file) => ({ by: `${name} run line`, file }))));
  assertAtTheDoor(named);
});

test("13.8 · the git hooks the dev loop installs run check files that exist", () => {
  const text = read("packages/base-dev-loop/src/provision-worktree.mjs");
  const named = ["PUSH_HOOK", "COMMIT_HOOK"].map((hook) => {
    const script = new RegExp(`const ${hook} = \\{[^}]*script: "([^"]+)"`).exec(text)?.[1];
    assert.ok(script, `provision-worktree.mjs declares ${hook} with a script`);
    return { by: hook, file: `${SRC}${script}` };
  });
  assertAtTheDoor(named);
});

test("13.8 · importing every file in src/door/ starts no program: no output, no exit code", async () => {
  const files = readdirSync(path.join(ROOT, DOOR)).filter((name) => /\.(mjs|ts)$/.test(name) && !/\.test\.(mjs|ts)$/.test(name));
  assert.deepEqual(files.sort(), Object.keys(DOOR_MODULES).sort(), `${DOOR} holds exactly the door files this test imports`);
  assert.equal(process.exitCode, undefined);
  const urls = files.map((name) => pathToFileURL(path.join(ROOT, DOOR, name)).href);
  const script = 'for (const url of process.argv.slice(1)) await import(url); process.stdout.write(`imported ${process.exitCode ?? 0}`);';
  const run = await runNode(["--import", "tsx", "--input-type=module", "-e", script, ...urls], { cwd: ROOT, timeout: 120_000 });
  assert.equal(run.stderr, "");
  assert.equal(run.stdout, "imported 0");
  assert.equal(run.status, 0);
});
