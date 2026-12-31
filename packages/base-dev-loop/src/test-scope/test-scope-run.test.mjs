import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { resultsTable as gateTable } from "../gate.mjs";
import { browserCheckout } from "../testing/browser-checkout.mjs";
import { browserSpec } from "../testing/browser-stub.mjs";
import { namedFolders, parseTestArgs, planRun, readWorkspace, RERUN_HINT, scopeLine, unitGlobs } from "./index.mjs";
import { changedFiles, classify, classifyGraph, readImportGraph, scopeFor } from "./test-scope.mjs";
import { fixture, git, repoRoot, workspace, write } from "../testing/test-scope-fixtures.mjs";

const UP = "../../" + "../";

test("2.7 a change under docs/ runs only the packages whose code reads that path, by a relative path; with no reader it runs nothing", (t) => {
  const root = workspace(t, {
    packages: {
      "packages/pages": { name: "@x/pages", files: { "src/page.test.ts": `const page = new URL("${UP}docs/hooks.md", import.meta.url);\n` } },
      "packages/mocks": { name: "@x/mocks", files: { "src/mock.test.ts": `const at = new URL("${UP}docs/design/", import.meta.url);\nconst fixture = "docs/research/look/notes.md";\n` } },
      "packages/site": { name: "@x/site", deps: ["@x/mocks"], files: { "src/s.test.ts": "" } },
      "packages/other": { name: "@x/other", files: { "src/o.test.ts": "" } },
    },
  });
  write(root, "docs/hooks.md", "# hooks\n");
  write(root, "docs/design/mock/page.js", "");
  const ws = readWorkspace(root);
  const none = classify(["docs/research/look/notes.md", "docs/design.md"], ws);
  assert.equal(none.mode, "affected");
  assert.deepEqual(none.dirs, []);
  assert.match(scopeLine(none), /^scope: affected — nothing — .*docs\/.*no test reads/);
  assert.deepEqual(classify(["docs/hooks.md"], ws).dirs, ["packages/pages"]);
  const read = classify(["docs/design/mock/page.js"], ws);
  assert.deepEqual(read.dirs, ["packages/mocks", "packages/site"], "a reader's dependents run too");
  assert.equal(read.reason, "1 under docs/, read by packages/mocks; their dependents: packages/site");
  assert.deepEqual(classify(["docs/design/mock/page.js", "packages/other/src/o.ts"], ws).dirs, ["packages/mocks", "packages/other", "packages/site"]);
});

test("2.7 the real workspace: a change to a design mock under docs/ runs no package's tests", () => {
  const decision = classify(["docs/design/capability-tree-3d/a-stone/page.js", "docs/research/notes.md"], readWorkspace(repoRoot));
  assert.equal(decision.mode, "affected");
  assert.deepEqual(decision.dirs, []);
});

test("2.2 any file the workspace graph cannot account for runs everything, and says which file", (t) => {
  const ws = readWorkspace(fixture(t));
  const wide = {
    "README.md": /README\.md/,
    "stories/library.md": /stories\/library\.md/,
    "pnpm-lock.yaml": /lockfile/,
    "pnpm-workspace.yaml": /pnpm-workspace\.yaml/,
    "package.json": /package\.json/,
    "packages/forest/package.json": /package\.json/,
    ".github/secret-check-exemptions.txt": /secret-check-exemptions\.txt/,
    "packages/README.md": /no workspace package/,
    "packages/gone/src/old.ts": /no workspace package/,
    "packages/pg/src/server.ts": /test harness/,
  };
  for (const [file, reason] of Object.entries(wide)) {
    const decision = classify(["packages/cli/src/z.ts", file], ws);
    assert.equal(decision.mode, "full", file);
    assert.match(decision.reason, reason, file);
  }
});

test("2.14 · with no change against origin/main, package scope selects no unit and its reason says no change was found", (t) => {
  const root = fixture(t);
  const ws = readWorkspace(root);
  const decision = classify([], ws);
  assert.notEqual(decision.mode, "full");
  assert.deepEqual(decision.dirs, []);
  assert.match(decision.reason, /no change/);
  assert.match(scopeLine(decision), /^scope: \S+ — nothing — .*no change/);
  const plan = planRun({ root, workspace: ws, decision });
  assert.deepEqual(plan.units, []);
});

test("the changes are the branch since it left main plus the working tree, untracked included", (t) => {
  const root = fixture(t);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "checkout", "-q", "-b", "work");
  write(root, "packages/cli/src/committed.ts", "1");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "on the branch");
  git(root, "checkout", "-q", "main");
  write(root, "packages/library/src/on-main.ts", "1");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main moves");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "checkout", "-q", "work");
  write(root, "packages/forest/src/d.test.ts", "edited, not staged");
  write(root, "apps/desktop/src/new.ts", "untracked");
  rmSync(path.join(root, "packages/pg/src/e.test.ts"));

  assert.deepEqual(changedFiles(root).sort(), [
    "apps/desktop/src/new.ts",
    "packages/cli/src/committed.ts",
    "packages/forest/src/d.test.ts",
    "packages/pg/src/e.test.ts",
  ]);
  const decision = scopeFor(root);
  assert.equal(decision.mode, "full", "the deleted file is in a package the harness runs on");
});

test("2.2 an origin/main that cannot be read runs everything, saying so", (t) => {
  const root = fixture(t);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  const decision = scopeFor(root);
  assert.equal(decision.mode, "full");
  assert.match(decision.reason, /origin\/main/);
});

test("the decision prints as one scope: line naming what runs and why", (t) => {
  const ws = readWorkspace(fixture(t));
  const affected = scopeLine(classify(["packages/agent-link/src/x.ts"], ws));
  assert.match(affected, /^scope: affected /);
  assert.ok(affected.includes("packages/agent-link") && affected.includes("packages/cli"), affected);
  assert.equal(affected.split("\n").length, 1);
  const full = scopeLine(classify(["pnpm-lock.yaml"], ws));
  assert.match(full, /^scope: full /);
  assert.match(full, /pnpm-lock\.yaml/);
});

test("a run is one unit per selected package with tests", (t) => {
  const root = fixture(t);
  const ws = readWorkspace(root);
  mkdirSync(path.join(root, "packages/empty/src"), { recursive: true });
  write(root, "packages/empty/package.json", JSON.stringify({ name: "@x/empty" }));
  const all = readWorkspace(root);

  const affected = planRun({ root, workspace: ws, decision: classify(["packages/agent-link/src/x.ts"], ws) });
  assert.deepEqual(affected.units, ["packages/agent-link", "packages/cli"]);

  const full = planRun({ root, workspace: all, decision: classify(["README.md"], all) });
  assert.deepEqual(full.units, [
    "apps/desktop",
    "packages/agent-link",
    "packages/cli",
    "packages/forest",
    "packages/library",
    "packages/pg",
  ], "a package with no test files is no unit");
});

test("a package whose tests are .test.mjs files is a unit, and its unit runs them", (t) => {
  const root = fixture(t);
  write(root, "packages/loop/package.json", JSON.stringify({ name: "@x/loop" }));
  write(root, "packages/loop/src/gate.test.mjs", "");
  const ws = readWorkspace(root);

  const all = planRun({ root, workspace: ws, decision: classify(["README.md"], ws) }).units;
  assert.ok(all.includes("packages/loop"), all.join(", "));
  assert.ok(unitGlobs("packages/loop").includes("packages/loop/src/**/*.test.mjs"));
});

test("2.24 · a file named to run in every scoped run is carried only when the caller names it, and a full run has it in its package already", (t) => {
  const root = fixture(t);
  write(root, "packages/dev-loop/package.json", JSON.stringify({ name: "@x/dev-loop" }));
  write(root, "packages/dev-loop/src/package-boundaries.test.mjs", "");
  write(root, "packages/dev-loop/src/other.test.mjs", "");
  write(root, "packages/forest/src/view/desktop-renderer-smoke.test.ts", "");
  const ws = readWorkspace(root);
  const decision = classify(["packages/agent-link/src/x.ts"], ws);
  assert.deepEqual(planRun({ root, workspace: ws, decision }).units, ["packages/agent-link", "packages/cli"], "the base runner names no file of storytree's own");
  assert.deepEqual(planRun({ root, workspace: ws, decision: classify(["packages/forest/src/x.ts"], ws) }).units, ["apps/desktop", "packages/forest"], "nor runs one of storytree's alone");

  const alwaysRun = ["packages/dev-loop/src/package-boundaries.test.mjs", "packages/dev-loop/src/gone.test.mjs"];
  assert.deepEqual(planRun({ root, workspace: ws, decision, alwaysRun }).units, [
    "packages/agent-link",
    "packages/cli",
    "packages/dev-loop/src/package-boundaries.test.mjs",
  ], "a named file that is not there is left out");
  assert.deepEqual(unitGlobs("packages/dev-loop/src/package-boundaries.test.mjs"), ["packages/dev-loop/src/package-boundaries.test.mjs"]);
  const all = planRun({ root, workspace: ws, decision: classify(["README.md"], ws), alwaysRun }).units;
  assert.ok(all.includes("packages/dev-loop") && !all.includes("packages/dev-loop/src/package-boundaries.test.mjs"), "a full run has it in its package already");
});

test("2.24 · the test runner runs in a repository that is not storytree's, at the root and with the lists its caller gives", (t) => {
  const root = workspace(t, { packages: { "packages/site": { name: "@w/site", files: { "src/site.ts": "", "src/site.test.mjs": "", "src/slow.test.mjs": "" } } } });
  write(root, "checks/layout.test.mjs", "");
  const runner = pathToFileURL(fileURLToPath(new URL("../test.mjs", import.meta.url))).href;
  write(root, "run.mjs", `import { testCommand } from ${JSON.stringify(runner)};
testCommand({ root: ${JSON.stringify(root)}, alwaysRun: ["checks/layout.test.mjs"], alone: ["packages/site/src/slow.test.mjs"] });
`);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  write(root, "packages/site/src/site.ts", "export {};\n");
  const home = mkdtempSync(path.join(tmpdir(), "test-elsewhere-"));
  t.after(() => removeTemp(home));
  const run = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), "run.mjs", "--scope"], { cwd: root, env: { ...process.env, STORYTREE_HOME: home }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^units: packages\/site, checks\/layout\.test\.mjs, packages\/site\/src\/slow\.test\.mjs$/m, run.stdout);
});

test("2.6 a folder under infra/ that holds tests is a unit: a full run runs it, and --only names it", (t) => {
  const root = fixture(t);
  write(root, "infra/host/host.mjs", "");
  write(root, "infra/host/host.test.mjs", "");
  write(root, "infra/notes/README.md", "");
  const ws = readWorkspace(root);

  const decision = classify(["infra/host/host.mjs"], ws);
  assert.equal(decision.mode, "full", "an infra change still runs everything: package tests may read its files");
  const units = planRun({ root, workspace: ws, decision }).units;
  assert.ok(units.includes("infra/host"), units.join(", "));
  assert.ok(!units.includes("infra/notes"), "a folder with no tests is no unit");
  assert.deepEqual(unitGlobs("infra/host"), ["infra/host/**/*.test.ts", "infra/host/**/*.test.mjs"]);
  assert.deepEqual(planRun({ root, workspace: ws, decision, flags: { only: ["infra/host"] } }).units, ["infra/host"]);
  assert.ok(!planRun({ root, workspace: ws, decision: classify(["packages/agent-link/src/x.ts"], ws) }).units.includes("infra/host"), "a package-only change does not run it");
});

test("2.3 --full forces everything, --only names units, and --rerun-failed runs what the last run failed or never reached", (t) => {
  const root = fixture(t);
  const ws = readWorkspace(root);
  const decision = classify(["packages/agent-link/src/x.ts"], ws);

  const forced = planRun({ root, workspace: ws, decision, flags: { full: true } });
  assert.equal(forced.decision.mode, "full");
  assert.match(forced.decision.reason, /--full/);
  assert.equal(forced.units.length, 6);

  const only = planRun({ root, workspace: ws, decision, flags: { only: ["forest", "@x/cli"] } });
  assert.deepEqual(only.units, ["packages/cli", "packages/forest"]);
  assert.match(scopeLine(only.decision), /^scope: only /);
  assert.throws(() => planRun({ root, workspace: ws, decision, flags: { only: ["nope"] } }), /nope/);

  const record = { units: { "packages/cli": "fail", "packages/library": "pass", "packages/forest": "not run" } };
  const rerun = planRun({ root, workspace: ws, decision, flags: { rerunFailed: true }, record });
  assert.deepEqual(rerun.units, ["packages/cli", "packages/forest"]);
  assert.match(scopeLine(rerun.decision), /^scope: rerun-failed /);

  const nothing = planRun({ root, workspace: ws, decision, flags: { rerunFailed: true }, record: undefined });
  assert.deepEqual(nothing.units, []);
  assert.match(nothing.decision.reason, /no earlier run/);
});

test("2.3 --help prints the runner's usage, and an unknown flag is refused naming the known ones, before any lock or Postgres", (t) => {
  assert.equal(parseTestArgs(["--help"]).help, true);
  assert.equal(parseTestArgs(["-h"]).help, true);
  assert.match(parseTestArgs(["--bogus"]).refusal, /--bogus/);
  assert.match(parseTestArgs(["--bogus"]).refusal, /--full.*--scope.*--only.*--rerun-failed/s);
  const passed = parseTestArgs(["--", "--full", "--only=cli", "--test-name-pattern=x", "a.test.mjs"]);
  assert.equal(passed.refusal, undefined);
  assert.equal(passed.flags.full, true);
  assert.deepEqual(passed.flags.only, ["cli"]);
  assert.deepEqual(passed.testArgs, ["--test-name-pattern=x", "a.test.mjs"]);

  const home = mkdtempSync(path.join(tmpdir(), "test-help-"));
  t.after(() => removeTemp(home));
  const env = { ...process.env, STORYTREE_HOME: home };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const run = (arg) => spawnSync(process.execPath, ["--import", "tsx", "packages/base-dev-loop/src/test.mjs", arg], { cwd: repoRoot, env, encoding: "utf8" });
  const help = run("--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /pnpm run test --rerun-failed/);
  assert.doesNotMatch(help.stdout + help.stderr, /^scope:|test Postgres/m);
  const unknown = run("--bogus");
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /--bogus/);
  assert.doesNotMatch(unknown.stdout + unknown.stderr, /^scope:|test Postgres/m);
});

test("the results table shows each unit PASS, FAIL or NOT RUN, and how to rerun the failures", () => {
  const resultsTable = (results) => gateTable(results, { rerunHint: RERUN_HINT });
  const table = resultsTable({ "packages/cli": "pass", "packages/forest": "fail", "apps/desktop": "not run" });
  assert.match(table, /PASS\s+packages\/cli/);
  assert.match(table, /FAIL\s+packages\/forest/);
  assert.match(table, /NOT RUN\s+apps\/desktop/);
  assert.match(table, /pnpm run test --rerun-failed/);
  assert.doesNotMatch(resultsTable({ "packages/cli": "pass" }), /rerun-failed/, "nothing to rerun, no hint");
});

test("2.5 a file named to run alone is a unit of its own whenever its package runs, and its package's unit runs every other file", (t) => {
  const root = fixture(t);
  write(root, "packages/forest/src/view/proof.test.ts", "");
  write(root, "packages/forest/src/view/other.test.ts", "");
  write(root, "packages/forest/src/more.test.mjs", "");
  const ws = readWorkspace(root);
  const alone = ["packages/forest/src/view/proof.test.ts", "packages/cli/src/gone.test.ts"];

  const scoped = planRun({ root, workspace: ws, decision: classify(["packages/forest/src/x.ts"], ws), alone }).units;
  assert.deepEqual(scoped, ["apps/desktop", "packages/forest", "packages/forest/src/view/proof.test.ts"]);
  assert.ok(planRun({ root, workspace: ws, decision: classify(["README.md"], ws), alone }).units.includes("packages/forest/src/view/proof.test.ts"));
  assert.deepEqual(planRun({ root, workspace: ws, decision: classify(["README.md"], ws), flags: { only: ["forest"] }, alone }).units, ["packages/forest", "packages/forest/src/view/proof.test.ts"]);
  assert.ok(!planRun({ root, workspace: ws, decision: classify(["packages/agent-link/src/x.ts"], ws), alone }).units.some((unit) => unit.endsWith(".test.ts")), "not when its package does not run");

  assert.deepEqual(unitGlobs("packages/forest", { root, alone }).sort(), ["packages/forest/src/d.test.ts", "packages/forest/src/more.test.mjs", "packages/forest/src/view/other.test.ts"]);
  assert.deepEqual(unitGlobs("packages/forest/src/view/proof.test.ts", { root, alone }), ["packages/forest/src/view/proof.test.ts"]);
  assert.ok(unitGlobs("packages/library", { root, alone }).includes("packages/library/src/**/*.test.ts"), "a package with no file to run alone keeps its globs");
});

test("2.5 · a graph decision whose only selected file in a package is a run-alone file runs exactly that file, without the package's unit or a run-alone file it does not select", (t) => {
  const root = fixture(t);
  write(root, "packages/forest/src/view/proof.test.ts", "");
  write(root, "packages/forest/src/view/unselected.test.ts", "");
  write(root, "packages/library/src/slow.test.ts", "");
  const ws = readWorkspace(root);
  const alone = ["packages/forest/src/view/proof.test.ts", "packages/forest/src/view/unselected.test.ts", "packages/library/src/slow.test.ts"];
  const decision = classifyGraph(["packages/forest/src/view/proof.test.ts"], ws, readImportGraph(root, ws));
  assert.deepEqual([decision.mode, decision.select], ["graph", { "packages/forest": ["packages/forest/src/view/proof.test.ts"] }]);

  assert.deepEqual(planRun({ root, workspace: ws, decision, alone }).units, ["packages/forest/src/view/proof.test.ts"]);
});

test("2.8 a package folder named to pnpm test runs that package, and any other folder is refused naming what the command takes", (t) => {
  const root = fixture(t);
  write(root, "docs/guide.md", "");
  const ws = readWorkspace(root);
  const named = namedFolders({ root, workspace: ws, testArgs: ["packages/cli/", "--test-only", "apps/desktop"] });
  assert.equal(named.refusal, undefined);
  assert.deepEqual(named.only, ["packages/cli", "apps/desktop"]);
  assert.deepEqual(named.testArgs, ["--test-only"]);
  const files = namedFolders({ root, workspace: ws, testArgs: ["packages/cli/src/c.test.ts"] });
  assert.deepEqual([files.only, files.testArgs], [[], ["packages/cli/src/c.test.ts"]]);
  const missing = namedFolders({ root, workspace: ws, testArgs: ["packages/cli/src/gone.test.ts"] });
  assert.deepEqual([missing.refusal, missing.testArgs], [undefined, ["packages/cli/src/gone.test.ts"]]);
  assert.match(namedFolders({ root, workspace: ws, testArgs: ["docs"] }).refusal, /docs is a folder.*test files.*plain pnpm test/s);
  assert.match(namedFolders({ root, workspace: ws, testArgs: ["packages/cli", "packages/forest/src/d.test.ts"] }).refusal, /files or package folders, not both/);

  const home = mkdtempSync(path.join(tmpdir(), "test-folder-"));
  t.after(() => removeTemp(home));
  const env = { ...process.env, STORYTREE_HOME: home };
  delete env.STORYTREE_HEAVY_LOCK_HOLDER;
  const run = (...args) => spawnSync(process.execPath, ["--import", "tsx", "packages/base-dev-loop/src/test.mjs", ...args], { cwd: repoRoot, env, encoding: "utf8" });
  const scoped = run("packages/base-dev-loop", "--scope");
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.match(scoped.stdout, /^scope: only /m);
  assert.match(scoped.stdout, /^units: packages\/base-dev-loop$/m);
  const refused = run("docs");
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /docs is a folder/);
  assert.doesNotMatch(refused.stdout + refused.stderr, /^scope:|test Postgres/m);
});

test("2.23 · given a browser runner, the *.browser.test.ts files that the change's scope, --only, --rerun-failed or --full chooses across every package are the one unit browser-tests, and no package's own unit holds one", (t) => {
  const web = "packages/web/src/a.browser.test.ts";
  const webNode = "packages/web/src/a.test.ts";
  const pages = "packages/pages/src/p.browser.test.ts";
  const brew = "factory/plugins/brew/src/b.browser.test.ts";
  const root = workspace(t, {
    packages: {
      "packages/web": { name: "@x/web", files: { "src/a.test.ts": "", "src/a.browser.test.ts": "" } },
      "packages/pages": { name: "@x/pages", files: { "src/p.browser.test.ts": "" } },
      "packages/plain": { name: "@x/plain", files: { "src/c.test.mjs": "" } },
      "factory/plugins/brew": { name: "@x/brew", files: { "src/b.browser.test.ts": "" } },
    },
  });
  const ws = readWorkspace(root);
  const browser = () => ({ args: [], env: {} });
  const planned = (decision, given = {}) => {
    const plan = planRun({ root, workspace: ws, decision, browser, ...given });
    return { units: [...plan.units].sort(), browserFiles: [...(plan.browserFiles ?? [])].sort() };
  };
  const all = classify(["README.md"], ws);
  const one = classify(["packages/web/src/x.ts"], ws);
  const graph = (select) => ({ mode: "graph", dirs: Object.keys(select), select, reason: "the graph chose them" });
  const whole = { units: ["browser-tests", "packages/plain", "packages/web"], browserFiles: [brew, pages, web] };

  assert.deepEqual(planned(all), whole);
  assert.deepEqual(planned(one, { flags: { full: true } }), whole);
  assert.deepEqual(planned(one), { units: ["browser-tests", "packages/web"], browserFiles: [web] });
  assert.deepEqual(planned(graph({ "packages/web": [webNode], "packages/pages": [pages] })), { units: ["browser-tests", "packages/web"], browserFiles: [pages] });
  assert.deepEqual(planned(graph({ "packages/web": [web] })), { units: ["browser-tests"], browserFiles: [web] });
  assert.deepEqual(planned(one, { flags: { only: ["pages"] } }), { units: ["browser-tests"], browserFiles: [pages] });
  assert.deepEqual(planned(one, { flags: { only: ["web"] } }), { units: ["browser-tests", "packages/web"], browserFiles: [web] });
  assert.deepEqual(planned(one, { flags: { only: ["plain"] } }), { units: ["packages/plain"], browserFiles: [] });
  assert.deepEqual(planned(one, { flags: { only: ["browser-tests"] } }), { units: ["browser-tests"], browserFiles: [brew, pages, web] });
  assert.deepEqual(planned(one, { flags: { rerunFailed: true }, record: { units: { "browser-tests": "fail", "packages/web": "pass" } } }), { units: ["browser-tests"], browserFiles: [brew, pages, web] });

  const run = (given) => globSync(unitGlobs("packages/web", { root, ...given }), { cwd: root }).map((file) => file.replaceAll("\\", "/")).sort();
  assert.deepEqual(run({ browser }), [webNode]);
  assert.deepEqual(run({ browser, select: { "packages/web": [web, webNode] } }), [webNode]);

  assert.deepEqual(planned(all, { browser: undefined }), { units: ["factory/plugins/brew", "packages/pages", "packages/plain", "packages/web"], browserFiles: [] });
  assert.deepEqual(run({}), [web, webNode]);
});

test("2.23 · given a browser runner, pnpm test --shard gives the one unit browser-tests to one shard, and neither shard a unit for a package whose only tests are browser tests", (t) => {
  const at = browserCheckout(t, {
    "packages/web/src/a.test.ts": "",
    "packages/web/src/a.browser.test.ts": browserSpec([]),
    "packages/pages/src/p.browser.test.ts": browserSpec([]),
  });
  const shards = [1, 2].map((index) => {
    const run = at.run(["--full", `--shard=${index}/2`, "--scope"]);
    assert.equal(run.status, 0, run.output);
    return /^this run is shard \d\/2: (.*)$/m.exec(run.output)[1].split(", ");
  });
  assert.deepEqual(shards.flat().sort(), ["browser-tests", "packages/web"]);
});

const noBrowserRunner = () => ({ args: [], env: {} });

function planner(root, alone = [], alwaysRun = []) {
  const ws = readWorkspace(root);
  return (decision, flags = {}, record) => {
    const plan = planRun({ root, workspace: ws, decision, flags, record, alone, alwaysRun, browser: noBrowserRunner });
    return { units: plan.units.toSorted(), browserFiles: plan.browserFiles };
  };
}

test("2.23 · given a browser runner, --rerun-failed keeps a failed package's own unit and a failed run-alone file's unit beside browser-tests, leaves out a failed unit that now holds no node test, and takes no browser file when browser-tests passed", (t) => {
  const web = "packages/web/src/a.browser.test.ts";
  const pages = "packages/pages/src/p.browser.test.ts";
  const proof = "packages/web/src/proof.test.ts";
  const root = workspace(t, {
    packages: {
      "packages/web": { name: "@x/web", files: { "src/a.test.ts": "", "src/proof.test.ts": "", "src/a.browser.test.ts": "" } },
      "packages/pages": { name: "@x/pages", files: { "src/p.browser.test.ts": "" } },
    },
  });
  const planned = planner(root, [proof]);
  const rerun = (units) => planned(classify(["README.md"], readWorkspace(root)), { rerunFailed: true }, { units });

  assert.deepEqual(rerun({ "browser-tests": "fail", "packages/web": "fail", [proof]: "not run", "packages/pages": "fail" }), { units: ["browser-tests", "packages/web", proof], browserFiles: [pages, web] });
  assert.deepEqual(rerun({ "browser-tests": "pass", "packages/web": "fail" }), { units: ["packages/web"], browserFiles: [] });
});

test("2.23 · given a browser runner, a browser file named to run alone or on every run is one of browser-tests' files, listed once, and no unit of its own, and one that is not there is left out", (t) => {
  const web = "packages/web/src/a.browser.test.ts";
  const pages = "packages/pages/src/p.browser.test.ts";
  const root = workspace(t, {
    packages: {
      "packages/web": { name: "@x/web", files: { "src/a.test.ts": "", "src/a.browser.test.ts": "" } },
      "packages/pages": { name: "@x/pages", files: { "src/p.browser.test.ts": "" } },
    },
  });
  const ws = readWorkspace(root);
  const planned = planner(root, [web], [pages, web, "packages/web/src/gone.browser.test.ts"]);
  const whole = { units: ["browser-tests", "packages/web"], browserFiles: [pages, web] };

  assert.deepEqual(planned(classify(["README.md"], ws)), whole);
  assert.deepEqual(planned(classify(["packages/web/src/x.ts"], ws)), whole);
  assert.deepEqual(planner(root, [web])(classify(["README.md"], ws), { only: ["web"] }), { units: ["browser-tests", "packages/web"], browserFiles: [web] });
});

test("2.23 · given a browser runner, an infra folder's browser files are in browser-tests and none in the folder's own unit, a folder holding only browser tests being no unit, --only takes such a folder, and --only=browser-tests is named among what was chosen, and refused where no runner is given", (t) => {
  const both = "infra/both/src/b.browser.test.ts";
  const node = "infra/both/src/b.test.ts";
  const pages = "infra/pages/p.browser.test.ts";
  const root = workspace(t, { packages: { "packages/web": { name: "@x/web", files: { "src/a.test.ts": "" } } } });
  for (const file of [both, node, pages]) write(root, file, "");
  const ws = readWorkspace(root);
  const planned = planner(root);
  const none = classify([], ws);

  assert.deepEqual(planned(none, { full: true }), { units: ["browser-tests", "infra/both", "packages/web"], browserFiles: [both, pages] });
  assert.deepEqual(planned(none, { only: ["infra/pages"] }), { units: ["browser-tests"], browserFiles: [pages] });
  assert.deepEqual(planned(none, { only: ["infra/both"] }), { units: ["browser-tests", "infra/both"], browserFiles: [both] });
  const named = planRun({ root, workspace: ws, decision: none, flags: { only: ["web", "browser-tests"] }, browser: noBrowserRunner });
  assert.equal(scopeLine(named.decision), "scope: only — packages/web, browser-tests — --only named them");
  assert.throws(() => planRun({ root, workspace: ws, decision: none, flags: { only: ["browser-tests"] } }), { message: "--only browser-tests: no workspace package or infra folder by that dir or name" });
  const run = (given) => unitGlobs("infra/both", { root, ...given }).flatMap((glob) => globSync(glob, { cwd: root })).map((file) => file.replaceAll("\\", "/")).sort();
  assert.deepEqual(run({ browser: noBrowserRunner }), [node]);
  assert.deepEqual(run({}), [both, node]);
});
