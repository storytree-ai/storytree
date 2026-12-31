import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { setFactory } from "@storytree/project-and-caller";

import * as factoryTests from "./factory-tests.mjs";
import { affectedFactoryTests, checkFactoryTests, factoryTestsFor } from "./factory-tests.mjs";
import { reach } from "./reach.mjs";
import { checkout, removeTemp, storytree } from "./testing.mjs";

const { waitUntil } = await reach(storytree, "@storytree/test-waits", ["@storytree/base-dev-loop"]);

const manifest = (name) => JSON.stringify({ name, type: "module" });
const BRANCH = {
  "packages/widget/package.json": manifest("@storytree/widget"),
  "packages/widget/src/index.mjs": 'export const value = "branch";\n',
  "packages/gadget-pkg/package.json": manifest("@storytree/gadget"),
  "packages/gadget-pkg/src/a.mjs": "export const a = 1;\n",
  "packages/other/package.json": manifest("@storytree/other"),
  "packages/other/src/index.mjs": "export const other = 1;\n",
  "packages/cli/package.json": manifest("@storytree/cli"),
  "packages/cli/src/bins/storytree.ts": "export {};\n",
};
const WIDGET_EDIT = ["packages/widget/src/index.mjs"];
const WIDGET_AND_GADGET_EDIT = [...WIDGET_EDIT, "packages/gadget-pkg/src/a.mjs"];

function put(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function plant(t, tests) {
  const { root } = checkout(t, BRANCH);
  const factory = mkdtempSync(path.join(tmpdir(), "factory-tests-factory-"));
  t.after(() => removeTemp(factory));
  symlinkSync(root, path.join(factory, "storytree"), "junction");
  for (const [file, text] of Object.entries(tests)) put(factory, file, text);
  return { root, factory };
}

const picked = (found) => found.map(({ file }) => file);
const T = (name) => `plugins/demo/src/${name}`;
const why = (found, file) => found.find((entry) => entry.file === file)?.why;

test("7.30 · a test file naming an edited package by an @storytree specifier or subpath is picked, one naming a lookalike, an unedited package, none or sitting under node_modules is not, and each pick comes sorted with a why naming its package", (t) => {
  const { root, factory } = plant(t, {
    [T("sub.test.ts")]: 'import { a } from "@storytree/widget/extra";\n',
    [T("direct.test.ts")]: 'import { a } from "@storytree/widget";\n',
    [T("gadget.test.mjs")]: 'import { a } from "@storytree/gadget";\n',
    [T("lookalike.test.ts")]: 'import { a } from "@storytree/widget-extra";\n',
    [T("other.test.ts")]: 'import { a } from "@storytree/other";\n',
    [T("none.test.ts")]: "export const a = 1;\n",
    "plugins/demo/node_modules/dep/dep.test.mjs": 'import { a } from "@storytree/widget";\n',
  });
  const found = affectedFactoryTests(root, factory, WIDGET_AND_GADGET_EDIT);
  assert.deepEqual(picked(found), [T("direct.test.ts"), T("gadget.test.mjs"), T("sub.test.ts")]);
  for (const entry of found) assert.deepEqual(Object.keys(entry).sort(), ["file", "why"]);
  assert.match(why(found, T("direct.test.ts")), /@storytree\/widget/);
  assert.match(why(found, T("sub.test.ts")), /@storytree\/widget/);
  assert.match(why(found, T("gadget.test.mjs")), /@storytree\/gadget/);
  assert.deepEqual(picked(affectedFactoryTests(root, factory, ["plugins/micks-dev-loop/src/x.mjs", "README.md"])), []);
});

test("7.30 · a test file reaching an edited package through relative imports (static, export-from, literal dynamic) is picked, one whose chain reaches only unedited packages, a missing file or a cycle is not", (t) => {
  const { root, factory } = plant(t, {
    [T("chain.test.mjs")]: 'import "./mid.mjs";\n',
    [T("mid.mjs")]: 'export * from "./leaf.mjs";\n',
    [T("leaf.mjs")]: 'export const deep = await import("./deep.mjs");\n',
    [T("deep.mjs")]: 'import { value } from "@storytree/widget";\n\nexport default value;\n',
    [T("typed.test.ts")]: 'import { helper } from "./helper.ts";\n',
    [T("helper.ts")]: 'export { value } from "@storytree/widget";\n',
    [T("clean.test.mjs")]: 'import "./clean.mjs";\nimport "./gone.mjs";\n',
    [T("clean.mjs")]: 'import { other } from "@storytree/other";\n',
    [T("cycle.test.mjs")]: 'import "./cycle.mjs";\n',
    [T("cycle.mjs")]: 'import "./cycle.test.mjs";\n',
  });
  const found = affectedFactoryTests(root, factory, WIDGET_EDIT);
  assert.deepEqual(picked(found), [T("chain.test.mjs"), T("typed.test.ts")]);
  assert.match(why(found, T("chain.test.mjs")), /@storytree\/widget/);
  assert.match(why(found, T("typed.test.ts")), /@storytree\/widget/);
});

test("7.30 · a test file whose reach() call names an edited package as its literal specifier or as one of its hops is picked, one reaching only unedited packages is not", (t) => {
  const { root, factory } = plant(t, {
    [T("spec.test.mjs")]: 'await reach(checkout, "@storytree/widget/actions");\n',
    [T("hop.test.mjs")]: 'await reach(checkout, "@storytree/other", ["@storytree/widget"]);\n',
    [T("second.test.mjs")]: 'await reach(checkout, "@storytree/other", ["@storytree/other", "@storytree/gadget"]);\n',
    [T("plain.test.mjs")]: 'await reach(checkout, "@storytree/other", ["@storytree/other2"]);\n',
  });
  const found = affectedFactoryTests(root, factory, WIDGET_AND_GADGET_EDIT);
  assert.deepEqual(picked(found), [T("hop.test.mjs"), T("second.test.mjs"), T("spec.test.mjs")]);
  assert.match(why(found, T("hop.test.mjs")), /@storytree\/widget/);
  assert.match(why(found, T("second.test.mjs")), /@storytree\/gadget/);
  assert.match(why(found, T("spec.test.mjs")), /@storytree\/widget/);
});

test("7.30 · a test file whose relative path resolves through the factory's storytree link into an edited package's folder is picked, whatever the package's name, and one resolving elsewhere or into an unedited package is not", (t) => {
  const { root, factory } = plant(t, {
    [T("link.test.mjs")]: 'import { value } from "../../../storytree/packages/widget/src/index.mjs";\n',
    [T("gadget.test.mjs")]: 'import { a } from "../../../storytree/packages/gadget-pkg/src/a.mjs";\n',
    [T("other.test.mjs")]: 'import { other } from "../../../storytree/packages/other/src/index.mjs";\n',
    [T("deep/nested.test.mjs")]: 'import { value } from "../../../../storytree/packages/widget/src/index.mjs";\n',
    [T("deep/wrong.test.mjs")]: 'import { value } from "../../../storytree/packages/widget/src/index.mjs";\n',
  });
  const found = affectedFactoryTests(root, factory, WIDGET_AND_GADGET_EDIT);
  assert.deepEqual(picked(found), [T("deep/nested.test.mjs"), T("gadget.test.mjs"), T("link.test.mjs")]);
  assert.match(why(found, T("link.test.mjs")), /widget/);
  assert.match(why(found, T("gadget.test.mjs")), /gadget/);
});

test("7.30 · when the branch edits packages/cli, the test files whose reached sources name storytree's command line are picked, and not when it edits another package", (t) => {
  const { root, factory } = plant(t, {
    [T("string.test.ts")]: 'const bin = "packages/cli/src/bins/storytree.ts";\n',
    [T("segments.test.ts")]: 'const bin = path.join(checkout, "packages", "cli", "src", "bins", "storytree.ts");\n',
    [T("reached.test.ts")]: 'import { bin } from "./cli-helper.ts";\n',
    [T("cli-helper.ts")]: 'export const bin = "packages/cli/src/bins/storytree.ts";\n',
    [T("sibling.test.ts")]: 'const file = "packages/cli/src/other.ts";\n',
    [T("widget.test.ts")]: 'import { a } from "@storytree/widget";\n',
  });
  const cli = affectedFactoryTests(root, factory, ["packages/cli/src/x.ts"]);
  assert.deepEqual(picked(cli), [T("reached.test.ts"), T("segments.test.ts"), T("string.test.ts")]);
  for (const entry of cli) assert.match(entry.why, /command line/i);
  assert.deepEqual(picked(affectedFactoryTests(root, factory, WIDGET_EDIT)), [T("widget.test.ts")]);
});

const RUNNER = [
  'import { spawnSync } from "node:child_process";',
  'import { appendFileSync, mkdirSync } from "node:fs";',
  'import path from "node:path";',
  'import { fileURLToPath } from "node:url";',
  'const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");',
  'mkdirSync(path.join(root, ".pgtest"), { recursive: true });',
  "let code = 0;",
  "for (const file of process.argv.slice(2)) {",
  '  const run = spawnSync(process.execPath, ["--test", file], { cwd: root, stdio: "ignore" });',
  "  if (run.status !== 0) {",
  "    code = 1;",
  '    appendFileSync(path.join(root, ".pgtest", "red-runs.jsonl"), JSON.stringify({ file }) + "\\n");',
  "  }",
  "}",
  "process.exitCode = code;",
  "",
].join("\n");

function runnerFactory(t, tests, runner = RUNNER) {
  const { root } = checkout(t, BRANCH);
  const factory = mkdtempSync(path.join(tmpdir(), "factory-tests-git-"));
  t.after(() => removeTemp(factory));
  put(factory, ".gitignore", "node_modules/\n/storytree\n.pgtest/\n");
  put(factory, "scripts/test.mjs", runner);
  for (const [file, text] of Object.entries(tests)) put(factory, file, text);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: factory, stdio: "pipe", encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "factory");
  symlinkSync(root, path.join(factory, "storytree"), "junction");
  return { root, factory, git };
}

const asserting = (expected) => `import assert from "node:assert/strict";\nimport { test } from "node:test";\n\nimport { value } from "../../../storytree/packages/widget/src/index.mjs";\n\ntest("value", () => assert.equal(value, "${expected}"));\n`;
const UNREACHED = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\ntest("never", () => assert.equal(1, 2));\n';

async function check(root, factory, install, ...given) {
  const changed = given.length === 0 ? WIDGET_EDIT : given[0];
  const said = { log: [], error: [] };
  const code = await checkFactoryTests(root, factory, changed, { log: (line) => said.log.push(String(line)), error: (line) => said.error.push(String(line)), install });
  return { code, log: said.log.join("\n"), error: said.error.join("\n") };
}

const worktrees = (git) => git("worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree "));

test("7.31 · a picked test that goes red in a worktree of the factory linked to the branch's checkout fails the check naming only that test file, the worktree is gone afterwards, and a test the branch does not reach is not run", async (t) => {
  const { root, factory, git } = runnerFactory(t, {
    [T("red.test.mjs")]: asserting("stale"),
    [T("green.test.mjs")]: asserting("branch"),
    [T("unreached.test.mjs")]: UNREACHED,
  });
  const seen = [];
  const verdict = await check(root, factory, (folder) => {
    seen.push({ folder, scripts: existsSync(path.join(folder, "scripts/test.mjs")), link: realpathSync(path.join(folder, "storytree")) });
  });
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /plugins\/demo\/src\/red\.test\.mjs/);
  assert.doesNotMatch(verdict.error, /green\.test\.mjs/);
  assert.doesNotMatch(verdict.error, /unreached\.test\.mjs/);
  assert.equal(seen.length, 1);
  assert.notEqual(path.resolve(seen[0].folder), path.resolve(factory));
  assert.equal(seen[0].scripts, true);
  assert.equal(seen[0].link, realpathSync(root));
  assert.equal(existsSync(seen[0].folder), false);
  assert.equal(existsSync(path.join(factory, ".pgtest")), false);
  assert.equal(worktrees(git).length, 1, git("worktree", "list"));
});

test("7.31 · picked tests that are green pass the check with nothing printed as an error and no worktree left behind", async (t) => {
  const { root, factory, git } = runnerFactory(t, {
    [T("one.test.mjs")]: asserting("branch"),
    [T("two.test.mjs")]: asserting("branch"),
    [T("unreached.test.mjs")]: UNREACHED,
  });
  const verdict = await check(root, factory, () => {});
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
  assert.equal(worktrees(git).length, 1, git("worktree", "list"));
});

test("7.31 · a picked run that exits non-zero without recording a red test file fails the check saying it exited non-zero and recorded no red test file, with no worktree left behind", async (t) => {
  const { root, factory, git } = runnerFactory(t, { [T("one.test.mjs")]: asserting("branch") }, "process.exitCode = 3;\n");
  const seen = [];
  const verdict = await check(root, factory, (folder) => {
    seen.push(folder);
  });
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /exited non-zero and recorded no red test file/);
  assert.doesNotMatch(verdict.error, /one\.test\.mjs/);
  assert.equal(seen.length, 1);
  assert.equal(existsSync(seen[0]), false);
  assert.equal(worktrees(git).length, 1, git("worktree", "list"));
});

function setEnv(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
}

function stubbedInstall(t, { offline, online }) {
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "install-temp-")));
  t.after(() => removeTemp(temp));
  const calls = path.join(temp, "calls.jsonl");
  const ran = path.join(temp, "ran.jsonl");
  const recording = `${RUNNER}appendFileSync(${JSON.stringify(ran)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`;
  const { root, factory, git } = runnerFactory(t, { [T("one.test.mjs")]: asserting("branch") }, recording);
  const bin = path.join(temp, "bin");
  put(bin, "pnpm", [
    `#!${process.execPath}`,
    'const { appendFileSync } = require("node:fs");',
    "const args = process.argv.slice(2);",
    `appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");`,
    `process.exitCode = args.includes("--offline") ? ${offline} : ${online};`,
    "",
  ].join("\n"));
  chmodSync(path.join(bin, "pnpm"), 0o755);
  put(bin, "pnpm.cmd", `@"${process.execPath}" "%~dp0pnpm" %*\r\n`);
  setEnv(t, { TMPDIR: temp, TEMP: temp, TMP: temp, PATH: `${bin}${path.delimiter}${process.env.PATH}` });
  const rows = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const left = () => ({ folders: readdirSync(temp).filter((name) => name.startsWith("factory-tests-")), worktrees: worktrees(git).slice(1) });
  return { temp, root, factory, installs: () => rows(calls), ran: () => rows(ran), left };
}

const OFFLINE = ["install", "--frozen-lockfile", "--offline"];
const ONLINE = ["install", "--frozen-lockfile"];

test("7.31 · with no install handed in, a failed offline pnpm install in the worktree is followed by an online one with the lockfile still frozen, and the picked test then runs and passes the check with nothing left behind", async (t) => {
  const { temp, root, factory, installs, ran, left } = stubbedInstall(t, { offline: 1, online: 0 });
  const verdict = await check(root, factory, undefined);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
  assert.deepEqual(installs().map(({ args }) => args), [OFFLINE, ONLINE]);
  for (const { cwd } of installs()) assert.match(path.relative(temp, cwd).split(path.sep).join("/"), /^factory-tests-[^/]+\/factory$/);
  assert.deepEqual(ran(), [[T("one.test.mjs")]]);
  assert.deepEqual(left(), { folders: [], worktrees: [] });
});

test("7.31 · when both the offline and the online pnpm install fail, the check does not pass but fails saying the install failed in its worktree, runs no test and leaves nothing behind", async (t) => {
  const { root, factory, installs, ran, left } = stubbedInstall(t, { offline: 1, online: 1 });
  const outcome = await check(root, factory, undefined).then(({ code }) => ({ code }), ({ message }) => ({ message }));
  assert.deepEqual(installs().map(({ args }) => args), [OFFLINE, ONLINE]);
  assert.deepEqual(outcome, { message: `pnpm install --frozen-lockfile failed in ${installs()[0].cwd}` });
  assert.deepEqual(ran(), []);
  assert.deepEqual(left(), { folders: [], worktrees: [] });
});

const WIDGET_TEST = { [T("widget.test.ts")]: 'import { a } from "@storytree/widget";\n' };

test("7.32 · a branch changing no package a factory test reaches is NOT RUN with the reason that it changes none a factory test reaches", (t) => {
  const { root, factory } = plant(t, WIDGET_TEST);
  for (const changed of [["packages/other/src/index.mjs"], ["plugins/micks-dev-loop/src/x.mjs"], []]) {
    const decision = factoryTestsFor(root, () => changed, factory);
    assert.equal(decision.run, false, changed.join());
    assert.match(decision.reason, /no storytree package a factory test reaches/);
  }
});

test("7.32 · a branch changing a package a factory test reaches runs the check with a reason", (t) => {
  const { root, factory } = plant(t, WIDGET_TEST);
  const decision = factoryTestsFor(root, () => WIDGET_EDIT, factory);
  assert.equal(decision.run, true);
  assert.equal(typeof decision.reason, "string");
  assert.notEqual(decision.reason, "");
  assert.doesNotMatch(decision.reason, /no storytree package/);
});

test("7.32 · when Git cannot say what the branch changes the check runs, conservatively, with a reason", (t) => {
  const { root, factory } = plant(t, WIDGET_TEST);
  const decision = factoryTestsFor(root, () => {
    throw new Error("no git");
  }, factory);
  assert.equal(decision.run, true, "Git that cannot say is checked, not passed");
  assert.match(decision.reason, /Git/);
  assert.match(decision.reason, /conservatively/);
});

const EVERY_PACKAGE_TESTS = {
  [T("widget.test.ts")]: 'import { a } from "@storytree/widget";\n',
  [T("gadget.test.mjs")]: 'import { a } from "@storytree/gadget/sub";\n',
  [T("other.test.mjs")]: 'import "../../../storytree/packages/other/src/index.mjs";\n',
  [T("bin.test.ts")]: 'const bin = "packages/cli/src/bins/storytree.ts";\n',
  [T("none.test.ts")]: "export const a = 1;\n",
};

test("7.32 · when the changed files are unknown, the picks are those of every package under the root edited: each test reaching any package, with a why naming it, and one reaching none is not picked", (t) => {
  const { root, factory } = plant(t, EVERY_PACKAGE_TESTS);
  const found = affectedFactoryTests(root, factory, undefined);
  assert.deepEqual(picked(found), [T("bin.test.ts"), T("gadget.test.mjs"), T("other.test.mjs"), T("widget.test.ts")]);
  assert.match(why(found, T("widget.test.ts")), /@storytree\/widget/);
  assert.match(why(found, T("gadget.test.mjs")), /@storytree\/gadget/);
  assert.match(why(found, T("other.test.mjs")), /packages\/other\//);
  assert.match(why(found, T("bin.test.ts")), /command line/i);
});

test("7.32 · when the changed files are unknown, the check runs the tests reaching any package and names each that goes red, not one reaching none", async (t) => {
  const { root, factory } = runnerFactory(t, {
    [T("widget-red.test.mjs")]: asserting("stale"),
    [T("other-red.test.mjs")]: 'import assert from "node:assert/strict";\nimport { test } from "node:test";\n\nimport { other } from "../../../storytree/packages/other/src/index.mjs";\n\ntest("other", () => assert.equal(other, 2));\n',
    [T("green.test.mjs")]: asserting("branch"),
    [T("unreached.test.mjs")]: UNREACHED,
  });
  const verdict = await check(root, factory, () => {}, undefined);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /plugins\/demo\/src\/widget-red\.test\.mjs/);
  assert.match(verdict.error, /plugins\/demo\/src\/other-red\.test\.mjs/);
  assert.doesNotMatch(verdict.error, /green\.test\.mjs/);
  assert.doesNotMatch(verdict.error, /unreached\.test\.mjs/);
});

const MERGE_TESTS = {
  [T("self.test.mjs")]: "export {};\n",
  [T("direct.test.mjs")]: 'import "./direct.mjs";\n',
  [T("direct.mjs")]: "export {};\n",
  [T("chain.test.mjs")]: 'import "./mid.mjs";\n',
  [T("mid.mjs")]: 'export * from "./lazy.mjs";\n',
  [T("lazy.mjs")]: 'export const deep = await import("./leaf.mjs");\n',
  [T("leaf.mjs")]: "export {};\n",
  [T("cross.test.mjs")]: 'import "../../other/src/shared.mjs";\n',
  "plugins/other/src/shared.mjs": "export {};\n",
  [T("gone.test.ts")]: 'import "./helper.ts";\n',
  [T("helper.ts")]: 'import "./gone.js";\n',
  [T("brief.test.mjs")]: 'export const rules = "pool-brief.md";\n',
  "plugins/other/src/pool-brief.md": "rules\n",
  [T("spawned.test.mjs")]: 'import "./spawner.mjs";\n',
  [T("spawner.mjs")]: 'export const script = "../../other/src/spawned.mjs";\n',
  "plugins/other/src/spawned.mjs": "export {};\n",
  [T("backup.test.mjs")]: 'export const kept = "pool-brief.md.bak";\n',
  [T("apart.test.mjs")]: 'import "./apart.mjs";\n',
  [T("apart.mjs")]: "export {};\n",
  [T("unimported.mjs")]: 'export const name = "orphan.md";\n',
  [T("tick.test.mjs")]: "export const a = `pool-brief.md`;\n",
  [T("rooted.test.mjs")]: 'export const a = `${root}/pool-brief.md`;\n',
  [T("longer.test.mjs")]: 'export const a = "redirect.mjs";\n',
};

test("7.34 · the merge pick holds each test file that is changed or reaches a changed file by relative imports (one now gone included) or by a string literal ending in its name, sorted, each with a why naming that file, and lists the changed files no test reaches", (t) => {
  const { factory } = plant(t, MERGE_TESTS);
  const found = factoryTests.mergedFactoryTests(factory, [
    T("self.test.mjs"),
    T("direct.mjs"),
    T("leaf.mjs"),
    "plugins/other/src/shared.mjs",
    T("gone.ts"),
    "plugins/other/src/pool-brief.md",
    "plugins/other/src/spawned.mjs",
    T("orphan.md"),
    T("lonely.mjs"),
    "README.md",
    T("removed.test.mjs"),
  ]);
  assert.deepEqual(Object.keys(found).sort(), ["picks", "unreached"], JSON.stringify(found));
  const reached = {
    "brief.test.mjs": /pool-brief\.md/,
    "chain.test.mjs": /leaf\.mjs/,
    "cross.test.mjs": /shared\.mjs/,
    "direct.test.mjs": /direct\.mjs/,
    "gone.test.ts": /gone\.ts/,
    "rooted.test.mjs": /pool-brief\.md/,
    "self.test.mjs": /self\.test\.mjs|changed/i,
    "spawned.test.mjs": /spawned\.mjs/,
    "tick.test.mjs": /pool-brief\.md/,
  };
  assert.deepEqual(picked(found.picks), Object.keys(reached).map(T));
  for (const [name, named] of Object.entries(reached)) assert.match(why(found.picks, T(name)), named);
  assert.doesNotMatch(why(found.picks, T("chain.test.mjs")), /direct\.mjs|shared\.mjs|pool-brief/);
  assert.deepEqual(found.unreached.filter((file) => file !== T("removed.test.mjs")).sort(), ["README.md", T("lonely.mjs"), T("orphan.md")]);
});

test("7.34 · a change under scripts/, to the root package.json, the lockfile, the workspace file or a plugin's package.json picks the whole suite naming that file, and a nested scripts folder or package.json does not", (t) => {
  const { factory } = plant(t, MERGE_TESTS);
  for (const file of ["scripts/test.mjs", "scripts/lib/runner.mjs", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "plugins/demo/package.json"]) {
    const found = factoryTests.mergedFactoryTests(factory, [T("direct.mjs"), file]);
    assert.deepEqual(Object.keys(found), ["whole"], `${file}: ${JSON.stringify(found)}`);
    assert.ok(found.whole.includes(file), `${file}: ${found.whole}`);
  }
  const nested = factoryTests.mergedFactoryTests(factory, [T("direct.mjs"), T("scripts/tool.mjs"), T("fixtures/package.json")]);
  assert.equal(nested.whole, undefined, nested.whole);
  assert.deepEqual(picked(nested.picks), [T("direct.test.mjs")]);
});

const O = (name) => `plugins/other/src/${name}`;
const naming = (literal) => `export const file = "${literal}";\n`;
const joining = (args) => `export const file = path.join(${args});\n`;
const SHARED_NAMES = {
  "plugins/demo/plan.json": "{}\n",
  "plugins/other/plan.json": "{}\n",
  [T("index.ts")]: "export {};\n",
  [O("index.ts")]: "export {};\n",
};

test("7.34 · a name another factory file also has counts only when the literal resolves to the changed file from the reached source's folder, or, holding a folder, from that source's plugin's folder or the factory's root; a bare name or a path to some other place does not pick, and a file seen only so is unreached", (t) => {
  const { factory } = plant(t, {
    ...SHARED_NAMES,
    "README.md": "the factory\n",
    "plugins/demo/README.md": "demo\n",
    [T("beside.test.mjs")]: naming("../plan.json"),
    [T("own-folder.test.mjs")]: naming("index.ts"),
    [T("nested.test.mjs")]: 'import "./deep/reader.mjs";\n',
    [T("deep/reader.mjs")]: naming("../../plan.json"),
    [T("from-plugin.test.mjs")]: naming("src/index.ts"),
    [O("from-root.test.mjs")]: naming("plugins/demo/plan.json"),
    [T("bare.test.mjs")]: naming("plan.json"),
    [T("bare-readme.test.mjs")]: naming("README.md"),
    [T("too-far.test.mjs")]: naming("../../plan.json"),
    [O("beside.test.mjs")]: naming("../plan.json"),
    [O("from-plugin.test.mjs")]: naming("src/index.ts"),
    [O("suffix.test.mjs")]: naming("demo/plan.json"),
    [T("borrowed.test.mjs")]: 'import "../../other/src/reader.mjs";\n',
    [O("reader.mjs")]: naming("src/index.ts"),
    [T("tick.test.mjs")]: "export const file = `../plan.json`;\n",
    [O("rooted.test.mjs")]: 'export const file = `${root}/plugins/demo/plan.json`;\n',
    [O("rooted-other.test.mjs")]: 'export const file = `${root}/plugins/other/plan.json`;\n',
  });
  const found = factoryTests.mergedFactoryTests(factory, ["plugins/demo/plan.json", T("index.ts"), "README.md"]);
  const reached = {
    [T("beside.test.mjs")]: "plugins/demo/plan.json",
    [T("from-plugin.test.mjs")]: T("index.ts"),
    [T("nested.test.mjs")]: "plugins/demo/plan.json",
    [T("own-folder.test.mjs")]: T("index.ts"),
    [T("tick.test.mjs")]: "plugins/demo/plan.json",
    [O("from-root.test.mjs")]: "plugins/demo/plan.json",
    [O("rooted.test.mjs")]: "plugins/demo/plan.json",
  };
  assert.deepEqual(picked(found.picks), Object.keys(reached), JSON.stringify(found));
  for (const [file, named] of Object.entries(reached)) assert.ok(why(found.picks, file).includes(named), `${file}: ${why(found.picks, file)}`);
  assert.deepEqual(found.unreached, ["README.md"]);
});

test("7.34 · a shared name counts when a run of consecutive literal arguments joined as a path resolves to the changed file, not when the run leads elsewhere, is broken by another argument or the literals are not arguments together", (t) => {
  const { factory } = plant(t, {
    ...SHARED_NAMES,
    [T("root-run.test.mjs")]: joining('root, "plugins", "demo", "plan.json"'),
    [T("here-run.test.mjs")]: joining('here, "..", "plan.json"'),
    [T("plugin-run.test.mjs")]: joining('plugin, "src", "index.ts"'),
    [T("other-run.test.mjs")]: joining('root, "plugins", "other", "plan.json"'),
    [O("here-run.test.mjs")]: joining('here, "..", "plan.json"'),
    [O("fixture-run.test.mjs")]: joining('root, "fixtures", "demo", "plan.json"'),
    [O("broken-run.test.mjs")]: joining('root, "plugins", name, "demo", "plan.json"'),
    [O("apart.test.mjs")]: 'export const a = "plugins";\nexport const b = "demo";\nexport const c = "plan.json";\n',
  });
  const found = factoryTests.mergedFactoryTests(factory, ["plugins/demo/plan.json", T("index.ts")]);
  const reached = {
    [T("here-run.test.mjs")]: "plugins/demo/plan.json",
    [T("plugin-run.test.mjs")]: T("index.ts"),
    [T("root-run.test.mjs")]: "plugins/demo/plan.json",
  };
  assert.deepEqual(picked(found.picks), Object.keys(reached), JSON.stringify(found));
  for (const [file, named] of Object.entries(reached)) assert.ok(why(found.picks, file).includes(named), `${file}: ${why(found.picks, file)}`);
  assert.deepEqual(found.unreached, []);
});

test("7.34 · a namesake only under node_modules, .git, .claude, .pgtest or the storytree link leaves any literal ending in the name picking, while one elsewhere in the factory, a changed file now gone included, makes a bare name not count", (t) => {
  const { factory } = plant(t, {
    [T("index.mjs")]: "export {};\n",
    "node_modules/dep/index.mjs": "export {};\n",
    "plugins/demo/node_modules/dep/index.mjs": "export {};\n",
    ".git/index.mjs": "export {};\n",
    ".claude/worktrees/lane/plugins/demo/src/index.mjs": "export {};\n",
    ".pgtest/index.mjs": "export {};\n",
    "plugins/demo/guide.md": "demo\n",
    "guide.md": "the factory\n",
    "plugins/other/schema.json": "{}\n",
    [T("elsewhere-index.test.mjs")]: naming("somewhere/else/index.mjs"),
    [O("bare-index.test.mjs")]: naming("index.mjs"),
    [T("schema.test.mjs")]: naming("../schema.json"),
    [O("guide.test.mjs")]: naming("guide.md"),
    [O("schema.test.mjs")]: naming("schema.json"),
  });
  const found = factoryTests.mergedFactoryTests(factory, [T("index.mjs"), "plugins/demo/guide.md", "plugins/demo/schema.json"]);
  assert.deepEqual(picked(found.picks), [T("elsewhere-index.test.mjs"), T("schema.test.mjs"), O("bare-index.test.mjs")], JSON.stringify(found));
  assert.deepEqual(found.unreached, ["plugins/demo/guide.md"]);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const HANDED = 'appendFileSync(path.join(root, ".pgtest", "handed.jsonl"), JSON.stringify(process.argv.slice(2)) + "\\n");\n';
const RECORDING = RUNNER + HANDED;

const valued = (name) => ({
  [T(`${name}.mjs`)]: "export const value = 1;\n",
  [T(`${name}.test.mjs`)]: `import assert from "node:assert/strict";\nimport { test } from "node:test";\n\nimport { value } from "./${name}.mjs";\n\ntest("value", () => assert.equal(value, 1));\n`,
});

const edited = (name) => ({ [T(`${name}.mjs`)]: "export const value = 1;\nexport const more = 2;\n" });

function mergeFactory(t, files, runner = RECORDING) {
  const { factory, git } = runnerFactory(t, { ".gitignore": "node_modules\n/storytree\n.pgtest/\n", ...files }, runner);
  unlinkSync(path.join(factory, "storytree"));
  symlinkSync(storytree, path.join(factory, "storytree"), "junction");
  const plugin = path.join(factory, "plugins/micks-dev-loop");
  cpSync(here, path.join(plugin, "src"), { recursive: true, filter: (source) => !/\.test\.m?[jt]s$/.test(source) });
  cpSync(path.join(here, "../package.json"), path.join(plugin, "package.json"));
  for (const name of ["package.json", "pnpm-workspace.yaml"]) cpSync(path.join(here, "testing", "old-factory", `${name}.txt`), path.join(factory, name));
  symlinkSync(path.join(here, "../node_modules"), path.join(plugin, "node_modules"), "junction");
  mkdirSync(path.join(factory, "node_modules", "@storytree"), { recursive: true });
  for (const [name, at] of [["tsx", "node_modules/tsx"], ["@storytree/local-postgres", "packages/local-postgres"]]) symlinkSync(realpathSync(path.join(storytree, at)), path.join(factory, "node_modules", name), "junction");
  const commit = (changes) => {
    for (const [file, text] of Object.entries(changes)) put(factory, file, text);
    git("add", "-A");
    git("commit", "-qm", "change");
  };
  commit({});
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "-b", "lane");
  const onMain = (changes, ...moves) => {
    git("checkout", "-q", "main");
    for (const [from, to] of moves) git("mv", from, to);
    commit(changes);
    git("update-ref", "refs/remotes/origin/main", "main");
    git("checkout", "-q", "lane");
  };
  const merge = () => git("merge", "-q", "--no-edit", "origin/main");
  const head = () => git("rev-parse", "HEAD").trim();
  const handed = () => {
    const file = path.join(factory, ".pgtest", "handed.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
  };
  return { factory, commit, onMain, merge, head, handed };
}

function started(factory, command, args) {
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined, STORYTREE_CHECKOUT: undefined, STORYTREE_FACTORY: path.join(factory, "nowhere"), npm_config_verify_deps_before_run: "false" };
  const run = spawnSync(command, args, { cwd: factory, env, encoding: "utf8", shell: process.platform === "win32" && command === "pnpm" });
  return { status: run.status, stderr: run.stderr, output: `${run.stdout}\n${run.stderr}` };
}

async function merged(factory, tested) {
  const said = [];
  const keep = (line) => said.push(String(line));
  const code = await factoryTests.testMerge(factory, tested, { log: keep, error: keep });
  return { code, said: said.join("\n") };
}

test("7.35 · pnpm test:merge <commit> hands the runner only the tests reached by what differs from that commit (a renamed-away file included) and by the branch's own changes, not by what main brought before it, prints each pick's why and each unreached file, and exits red as the run does", (t) => {
  const { factory, commit, onMain, merge, head, handed } = mergeFactory(t, {
    ...valued("own"),
    ...valued("early"),
    ...valued("incoming"),
    ...valued("moved"),
    ...valued("quiet"),
  });
  commit({ ...edited("own"), "NOTES.md": "the lane's\n" });
  onMain(edited("early"));
  merge();
  const tested = head();
  onMain({ ...edited("incoming"), "OTHER.md": "main's\n" }, [T("moved.mjs"), T("renamed.mjs")]);
  merge();
  const run = started(factory, "pnpm", ["run", "test:merge", tested]);
  assert.deepEqual(handed(), [[T("incoming.test.mjs"), T("moved.test.mjs"), T("own.test.mjs")]], run.output);
  assert.equal(run.status, 1, run.output);
  const lines = run.output.split("\n");
  for (const name of ["incoming", "moved", "own"]) assert.ok(lines.some((line) => line.includes(T(`${name}.test.mjs`)) && line.includes(`${name}.mjs`)), `no why for ${name}: ${run.output}`);
  assert.match(run.output, /NOTES\.md/);
  assert.match(run.output, /OTHER\.md/);
});

test("7.35 · a green picked run exits 0, and when no test is reached it says so, exits 0 and runs nothing, not the whole suite", async (t) => {
  const green = mergeFactory(t, { ...valued("own"), ...valued("quiet") });
  const before = green.head();
  green.commit(edited("own"));
  const ran = await merged(green.factory, before);
  assert.equal(ran.code, 0, ran.said);
  assert.deepEqual(green.handed(), [[T("own.test.mjs")]], ran.said);

  const idle = mergeFactory(t, valued("quiet"));
  const tested = idle.head();
  idle.onMain({ "OTHER.md": "main's\n" });
  idle.merge();
  const none = await merged(idle.factory, tested);
  assert.equal(none.code, 0, none.said);
  assert.deepEqual(idle.handed(), [], none.said);
  assert.match(none.said, /no factory test reaches a changed file, so there is nothing to run/);
  assert.match(none.said, /OTHER\.md/);
});

test("7.35 · a merge that reaches every test runs the runner with no test file, says why, and exits with that run's own code", async (t) => {
  const { factory, onMain, merge, head, handed } = mergeFactory(t, valued("quiet"), RECORDING + "process.exitCode = 3;\n");
  const tested = head();
  onMain({ "plugins/demo/package.json": manifest("demo") });
  merge();
  const run = await merged(factory, tested);
  assert.deepEqual(handed(), [[]], run.said);
  assert.equal(run.code, 3, run.said);
  assert.match(run.said, /plugins\/demo\/package\.json/);
});

const SIGNALLED = RECORDING + 'process.kill(process.pid, "SIGKILL");\n';

test("7.35 · a picked run and a whole-suite run that a signal ends each make test:merge return 1, not success", async (t) => {
  const one = mergeFactory(t, valued("own"), SIGNALLED);
  const before = one.head();
  one.commit(edited("own"));
  const picks = await merged(one.factory, before);
  assert.deepEqual(one.handed(), [[T("own.test.mjs")]], picks.said);
  assert.equal(picks.code, 1, picks.said);

  const all = mergeFactory(t, valued("quiet"), SIGNALLED);
  const tested = all.head();
  all.commit({ "plugins/demo/package.json": manifest("demo") });
  const whole = await merged(all.factory, tested);
  assert.deepEqual(all.handed(), [[]], whole.said);
  assert.equal(whole.code, 1, whole.said);
});

test("7.35 · a missing commit and one Git does not know are each refused with exit 1 and a message about the commit, and nothing is run", (t) => {
  const { factory, commit, handed } = mergeFactory(t, valued("own"));
  commit(edited("own"));
  for (const given of [[], ["0123456789012345678901234567890123456789"]]) {
    const run = started(factory, process.execPath, ["plugins/micks-dev-loop/src/factory-tests.mjs", "--merged", ...given]);
    assert.equal(run.status, 1, run.output);
    assert.match(run.stderr, /commit/i);
    assert.doesNotMatch(run.stderr, /^[\t ]+at /m, run.output);
    assert.deepEqual(handed(), [], run.output);
  }
});

const UNDER_WAY = (name) => `console.log("under way", process.pid, "${name}");`;
const HANGING_RUNNER = [
  'import { spawnSync } from "node:child_process";',
  'import { readFileSync } from "node:fs";',
  `import { start } from ${JSON.stringify(import.meta.resolve("@storytree/local-postgres"))};`,
  'process.on("SIGINT", () => {});',
  'await start({ dataDir: ".pgtest/data", settings: { fsync: "off" } });',
  'console.log("under way", Number(readFileSync(".pgtest/data/postmaster.pid", "utf8").split("\\n")[0]), "postgres");',
  UNDER_WAY("runner"),
  'spawnSync(process.execPath, ["scripts/tests.mjs"], { stdio: "inherit" });',
  "",
].join("\n");
const HANGING_TESTS = [
  'import { spawnSync } from "node:child_process";',
  'process.on("SIGINT", () => {});',
  UNDER_WAY("tests"),
  'spawnSync(process.execPath, ["scripts/test-file.mjs"], { stdio: "inherit" });',
  "",
].join("\n");
const HANGING_TEST_FILE = [
  'import { mkdirSync } from "node:fs";',
  'const reds = new URL("../.pgtest", import.meta.url);',
  'process.on("SIGINT", () => process.exit(0));',
  "setInterval(() => {",
  "  try {",
  "    mkdirSync(reds, { recursive: true });",
  "  } catch {}",
  "}, 20);",
  UNDER_WAY("test file"),
  "",
].join("\n");
const HANGING_PNPM = [
  `#!${process.execPath}`,
  'const { mkdirSync } = require("node:fs");',
  'const path = require("node:path");',
  "const folder = process.cwd();",
  'setInterval(() => mkdirSync(path.join(folder, "node_modules"), { recursive: true }), 20);',
  UNDER_WAY("install"),
  "",
].join("\n");

const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function endPostgres(temp, printed) {
  const recorded = readdirSync(temp)
    .filter((name) => name.startsWith("factory-tests-"))
    .map((name) => path.join(temp, name, "factory", ".pgtest", "data", "postmaster.pid"))
    .filter((file) => existsSync(file))
    .map((file) => Number(readFileSync(file, "utf8").split("\n")[0]));
  const left = [printed, ...recorded].filter((pid) => pid > 0 && alive(pid));
  for (const pid of new Set(left)) process.kill(pid, "SIGQUIT");
  await waitUntil(() => !left.some(alive), 10_000, "the test's throwaway Postgres to end");
}

async function stopped(t, { signal, group = false, installing = false }) {
  const tests = { [T("one.test.mjs")]: asserting("branch"), "scripts/tests.mjs": HANGING_TESTS, "scripts/test-file.mjs": HANGING_TEST_FILE };
  const { root, factory, git } = runnerFactory(t, tests, HANGING_RUNNER);
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "stopped-temp-")));
  const bin = path.join(temp, "bin");
  put(bin, "pnpm", HANGING_PNPM);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  const script = path.join(temp, "check.mjs");
  const options = installing ? "" : ", { install: () => {} }";
  writeFileSync(script, `import { checkFactoryTests } from ${JSON.stringify(new URL("./factory-tests.mjs", import.meta.url).href)};
process.exitCode = await checkFactoryTests(${JSON.stringify(root)}, ${JSON.stringify(factory)}, ${JSON.stringify(WIDGET_EDIT)}${options});
`);
  const env = { ...process.env, TMPDIR: temp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), script], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  const pids = () => Object.fromEntries([...out.matchAll(/under way (\d+) ([^\n]+)\n/g)].map(([, pid, name]) => [name, Number(pid)]));
  t.after(async () => {
    if (alive(-child.pid)) process.kill(-child.pid, "SIGKILL");
    await endPostgres(temp, pids().postgres);
    await removeTemp(temp);
  });
  child.stderr.on("data", (chunk) => (err += chunk));
  const ended = new Promise((resolve) => child.once("exit", (code, by) => resolve({ code, by })));
  const awaited = installing ? ["install"] : ["postgres", "runner", "tests", "test file"];
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (awaited.every((name) => name in pids())) resolve();
    });
    ended.then(({ code, by }) => reject(new Error(`the run ended (${by ?? code}) before it was under way\n${out}${err}`)));
  });
  const folders = () => readdirSync(temp).filter((name) => name.startsWith("factory-tests-"));
  assert.equal(folders().length, 1, "the run made its folder");
  assert.equal(worktrees(git).length, 2, "and its worktree");
  process.kill(group ? -child.pid : child.pid, signal);
  const { code, by } = await ended;
  const running = () => Object.entries(pids()).filter(([, pid]) => alive(pid)).map(([name]) => name).sort();
  await waitUntil(() => running().length === 0, 10_000, "the processes of a stopped run to end").catch(() => {});
  const exit = group ? (code === 0 ? "passed" : "non-zero") : by ?? code;
  return { exit, running: running(), folders: folders(), worktrees: worktrees(git).slice(1) };
}

test("7.37 · a run stopped by SIGTERM while it installs, or by SIGINT to its process group or SIGHUP while its tests run, ends every process of its install or test run and the throwaway Postgres in its worktree, leaves no factory-tests folder and no worktree in the factory's list, and exits non-zero, with 128 + the signal's number when only its process is signalled", { timeout: 120_000, skip: process.platform === "win32" && "platform:posix: signals and process groups stop a run" }, async (t) => {
  const [installing, group, testing] = await Promise.all([
    stopped(t, { signal: "SIGTERM", installing: true }),
    stopped(t, { signal: "SIGINT", group: true }),
    stopped(t, { signal: "SIGHUP" }),
  ]);
  assert.deepEqual({ "SIGTERM while installing": installing, "SIGINT to the group while testing": group, "SIGHUP while testing": testing }, {
    "SIGTERM while installing": { exit: 128 + 15, running: [], folders: [], worktrees: [] },
    "SIGINT to the group while testing": { exit: "non-zero", running: [], folders: [], worktrees: [] },
    "SIGHUP while testing": { exit: 128 + 1, running: [], folders: [], worktrees: [] },
  });
});

test("7.38 · a run that makes a worktree first removes each factory-tests folder left in the temporary folder over a day ago, with its worktree in the factory's list, and leaves one under a day old and a lookalike folder", async (t) => {
  const { root, factory, git } = runnerFactory(t, { [T("one.test.mjs")]: asserting("branch") });
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "swept-temp-")));
  t.after(() => removeTemp(temp));
  const leftOver = (name, hours, { registered = true } = {}) => {
    const folder = path.join(temp, name);
    mkdirSync(folder);
    if (registered) {
      git("worktree", "add", "-q", "--detach", path.join(folder, "factory"), "HEAD");
      symlinkSync(root, path.join(folder, "factory", "storytree"), "junction");
    }
    const then = new Date(Date.now() - hours * 3_600_000);
    utimesSync(folder, then, then);
  };
  leftOver("factory-tests-day", 25);
  leftOver("factory-tests-month", 30 * 24);
  leftOver("factory-tests-unregistered", 25, { registered: false });
  leftOver("factory-tests-recent", 23);
  leftOver("factory-testsuite", 25, { registered: false });
  setEnv(t, { TMPDIR: temp, TEMP: temp, TMP: temp });
  const folders = () => readdirSync(temp).filter((name) => name.startsWith("factory-test")).sort();
  const trees = () => worktrees(git).slice(1).map((line) => path.relative(realpathSync.native(temp), line.slice("worktree ".length)).split(path.sep).join("/")).sort();
  const kept = { folders: ["factory-tests-recent", "factory-testsuite"], worktrees: ["factory-tests-recent/factory"] };
  const installs = [];
  const verdict = await check(root, factory, (folder) => {
    const own = path.relative(temp, folder).split(path.sep)[0];
    assert.match(own, /^factory-tests-/, "the run works in the temporary folder");
    installs.push({ folders: folders().filter((name) => name !== own), worktrees: trees().filter((tree) => !tree.startsWith(`${own}/`)) });
  });
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.deepEqual(installs, [kept], "the old leftovers are gone before the run installs");
  assert.deepEqual({ folders: folders(), worktrees: trees() }, kept);
  assert.equal(existsSync(path.join(temp, "factory-tests-recent", "factory", "scripts", "test.mjs")), true);
});

test("7.39 · check:factory-tests picks and runs the tests of the factory folder this computer's settings name, leaving out a plugin that also stands in the checkout's factory/plugins, and is NOT RUN with the reason when that folder holds no other plugin or is absent", async (t) => {
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "settings-temp-")));
  t.after(() => removeTemp(temp));
  const ran = path.join(temp, "ran.jsonl");
  const recording = `${RUNNER}appendFileSync(${JSON.stringify(ran)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`;
  const voice = "plugins/voice/src/voice.test.mjs";
  const shared = "plugins/shared/src/shared.test.mjs";
  const { root, factory } = runnerFactory(t, { [voice]: asserting("branch"), [shared]: asserting("stale") }, recording);
  put(root, "factory/plugins/shared/package.json", manifest("shared"));
  put(root, "packages/widget/src/index.mjs", 'export const value = "branch";\nexport const more = 1;\n');
  const home = path.join(temp, "home");
  setFactory(factory, home);
  const bin = path.join(temp, "bin");
  put(bin, "pnpm", `#!${process.execPath}\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  put(bin, "pnpm.cmd", "@exit /b 0\r\n");
  const script = fileURLToPath(new URL("./factory-tests.mjs", import.meta.url));
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_CHECKOUT: storytree, STORYTREE_FACTORY: undefined, NODE_TEST_CONTEXT: undefined, TMPDIR: temp, TEMP: temp, TMP: temp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const asked = (...args) => spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script, ...args], { cwd: root, env, encoding: "utf8" });
  const decision = () => {
    const run = asked("--when");
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout.trim().split("\n").at(-1));
  };

  const one = decision();
  assert.equal(one.run, true, JSON.stringify(one));
  assert.match(one.reason, /^1 factory test file reach/);
  const checked = asked();
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.ok(checked.stdout.includes(voice), checked.stdout + checked.stderr);
  assert.doesNotMatch(checked.stdout + checked.stderr, /shared/);
  assert.ok(existsSync(ran), `the picked test ran\n${checked.stdout}${checked.stderr}`);
  assert.deepEqual(JSON.parse(readFileSync(ran, "utf8")), [voice]);

  await removeTemp(path.join(factory, "plugins", "voice"));
  const only = decision();
  assert.equal(only.run, false, JSON.stringify(only));
  assert.ok(only.reason.includes(factory), `the reason names the folder with no other plugin: ${only.reason}`);

  await removeTemp(factory);
  const absent = decision();
  assert.equal(absent.run, false, JSON.stringify(absent));
  assert.ok(absent.reason.includes(factory), `the reason names the absent folder: ${absent.reason}`);
});

test("7.39 · check:factory-tests picks and runs no test of a plugin whose package.json names in `frozen` where it lives now, reads one with no or an unreadable package.json, and is NOT RUN with the reason when only shared and frozen plugins are left", async (t) => {
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), "frozen-temp-")));
  t.after(() => removeTemp(temp));
  const ran = path.join(temp, "ran.jsonl");
  const recording = `${RUNNER}appendFileSync(${JSON.stringify(ran)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`;
  const testOf = (name) => `plugins/${name}/src/${name}.test.mjs`;
  const read = ["bare", "thawed", "torn", "voice"];
  const { root, factory } = runnerFactory(t, {
    ...Object.fromEntries(read.map((name) => [testOf(name), asserting("branch")])),
    [testOf("shared")]: asserting("stale"),
    [testOf("spend")]: asserting("stale"),
    "plugins/spend/package.json": JSON.stringify({ name: "spend", type: "module", frozen: "factory/plugins/session-manager/src/spend" }),
    "plugins/thawed/package.json": JSON.stringify({ name: "thawed", type: "module", frozen: false }),
    "plugins/torn/package.json": "{ torn",
    "plugins/voice/package.json": manifest("voice"),
  }, recording);
  put(root, "factory/plugins/shared/package.json", manifest("shared"));
  put(root, "packages/widget/src/index.mjs", 'export const value = "branch";\nexport const more = 1;\n');
  const home = path.join(temp, "home");
  setFactory(factory, home);
  const bin = path.join(temp, "bin");
  put(bin, "pnpm", `#!${process.execPath}\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  put(bin, "pnpm.cmd", "@exit /b 0\r\n");
  const script = fileURLToPath(new URL("./factory-tests.mjs", import.meta.url));
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_CHECKOUT: storytree, STORYTREE_FACTORY: undefined, NODE_TEST_CONTEXT: undefined, TMPDIR: temp, TEMP: temp, TMP: temp, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const asked = (...args) => spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), script, ...args], { cwd: root, env, encoding: "utf8" });
  const decision = () => {
    const run = asked("--when");
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout.trim().split("\n").at(-1));
  };

  const one = decision();
  assert.equal(one.run, true, JSON.stringify(one));
  assert.match(one.reason, /^4 factory test files reach/);
  const checked = asked();
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.doesNotMatch(checked.stdout + checked.stderr, /shared|spend/);
  assert.ok(existsSync(ran), `the picked tests ran\n${checked.stdout}${checked.stderr}`);
  assert.deepEqual(JSON.parse(readFileSync(ran, "utf8")), read.map(testOf));

  await Promise.all(read.map((name) => removeTemp(path.join(factory, "plugins", name))));
  const only = decision();
  assert.equal(only.run, false, JSON.stringify(only));
  assert.ok(only.reason.includes(factory), `the reason names the folder with no plugin to read: ${only.reason}`);
  assert.match(only.reason, /frozen/);
});
