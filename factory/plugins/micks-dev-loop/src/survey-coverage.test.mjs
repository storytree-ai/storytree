import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { reach } from "./reach.mjs";
import { checkout, removeTemp, storytree } from "./testing.mjs";
import { leaseHome } from "./testing/lease-home.mjs";
import { heavyLockBusy } from "./heavy-lock.mjs";
import { coverageOf, packagesNamed } from "./survey-coverage.mjs";

const { executedFiles, recordBrowserCoverage } = await reach(storytree, "@storytree/repo-checks/coverage-map");
const { takeWorktreeRun } = await reach(storytree, "@storytree/base-dev-loop/worktree-run");
const { quietFor, startNode, waitUntil } = await reach(storytree, "@storytree/test-waits", ["@storytree/base-dev-loop"]);

test("13.2 a coverage run records, for each source file, the numbered tests of each number that executed it times the functions of it they ran, in processes the tests started and through a bundle's source map", async () => {
  const work = mkdtempSync(path.join(tmpdir(), "survey-coverage-"));
  const pkg = path.join(work, "keys");
  try {
    mkdirSync(path.join(pkg, "src"), { recursive: true });
    mkdirSync(path.join(pkg, "dist"));
    const write = (file, text) => writeFileSync(path.join(pkg, file), text);
    write("src/work.mjs", "export function work() {\n  return 1;\n}\nexport function again() {\n  return 2;\n}\n");
    write("src/idle.mjs", "export function idle() {\n  return 0;\n}\n");
    write("src/child.mjs", 'import { again, work } from "./work.mjs";\nwork();\nagain();\n');
    write("src/mapped.ts", "export function mapped() {\n  return 2;\n}\n");
    write("dist/bundle.mjs", `function mapped() { return 2; }\nmapped();\n//# sourceMappingURL=bundle.mjs.map\n`);
    write("dist/bundle.mjs.map", JSON.stringify({ version: 3, sources: ["../src/mapped.ts"], names: [], mappings: "AAAA" }));
    write("src/run.test.mjs", [
      'import { execFileSync } from "node:child_process";',
      'import { fileURLToPath } from "node:url";',
      'import { test } from "node:test";',
      'const here = new URL(".", import.meta.url);',
      'test("keys 2.1 runs the child", () => { execFileSync(process.execPath, [fileURLToPath(new URL("child.mjs", here))]); });',
      'test("2.2 runs the bundle", () => { execFileSync(process.execPath, [fileURLToPath(new URL("../dist/bundle.mjs", here))]); });',
      'test("forest-world 9.1 names another story", () => {});',
      'test("unnumbered", () => {});',
      "",
    ].join("\n"));
    write("src/plain.test.mjs", 'import { test } from "node:test";\ntest("no number", () => {});\n');
    write("src/failed.mjs", "export function failed() { return 9; }\n");
    write("src/failed.test.mjs", 'import { test } from "node:test";\nimport { failed } from "./failed.mjs";\ntest("9.1 fails after execution", () => { failed(); throw Error("proof failed"); });\n');

    const map = await coverageOf({ root: pkg, pkgDir: pkg, env: process.env });
    assert.deepEqual(map, { "src/mapped.ts": { 2: 2 }, "src/work.mjs": { 2: 4 } });
  } finally {
    await removeTemp(work);
  }
});

test("13.2 measured browser bundle inputs survive Node regeneration, scoped to passing proofs in their own story", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "survey-browser-"));
  const work = path.join(temp, "linked");
  mkdirSync(path.join(temp, "actual"));
  symlinkSync(path.join(temp, "actual"), work, "junction");
  const pkg = path.join(work, "keys");
  try {
    for (const dir of ["keys/src", "keys/dist", "foreign/src", "coverage"]) mkdirSync(path.join(work, dir), { recursive: true });
    const source = 'function clicked() { return 42; }\nfunction idle() { return 0; }\nfunction foreign() { return 1; }\nconsole.log(clicked() + foreign());\n';
    const sourceMap = { version: 3, sources: ["../src/view.ts", "../src/idle.ts", "../../foreign/src/work.ts"], names: [], mappings: "AAAA;ACAA;ACAA" };
    const bundlePath = path.join(pkg, "dist/bundle.cjs");
    writeFileSync(bundlePath, source + "//# sourceMappingURL=bundle.cjs.map\n");
    writeFileSync(bundlePath + ".map", JSON.stringify(sourceMap));
    for (const file of ["keys/src/view.ts", "keys/src/idle.ts", "foreign/src/work.ts"]) writeFileSync(path.join(work, file), source);
    const coverageDir = path.join(work, "coverage");
    assert.equal(execFileSync(process.execPath, ["--enable-source-maps", bundlePath], { env: { ...process.env, NODE_V8_COVERAGE: coverageDir }, encoding: "utf8" }).trim(), "43");
    const records = readdirSync(coverageDir).map(file => JSON.parse(readFileSync(path.join(coverageDir, file), "utf8")));
    const bundles = records.flatMap(record => record.result).filter(script => script.url.endsWith("bundle.cjs"));
    assert.equal(bundles.length, 1, "the child reported exactly one fixture bundle");
    const [measured] = bundles;
    assert.ok(measured.functions.find(fn => fn.functionName === "clicked").ranges[0].count > 0);
    assert.equal(measured.functions.find(fn => fn.functionName === "idle").ranges[0].count, 0);
    const scripts = [{ bundlePath, source, sourceMap, functions: measured.functions }];
    const proof = "keys 2.1 the click answers";
    assert.deepEqual(recordBrowserCoverage({ pkgDir: pkg, proof, passed: true, scripts }), { "src/view.ts": { 2: 1 } });
    recordBrowserCoverage({ pkgDir: pkg, proof, passed: true, scripts });
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof: "forest-world 2.1 foreign", passed: true, scripts }), /own story/);
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof: "keys 3.1 failed", passed: false, scripts }), /passing/);
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof: "keys 4.1 idle", passed: true, scripts: [{ ...scripts[0], functions: measured.functions.filter(fn => fn.functionName === "idle") }] }), /executed/);
    writeFileSync(path.join(pkg, "src/node.mjs"), "export function answer() { return 7; }\n");
    writeFileSync(path.join(pkg, "src/node.test.mjs"), 'import { test } from "node:test";\nimport { answer } from "./node.mjs";\ntest("keys 5.1 answers", () => { if (answer() !== 7) throw Error("wrong answer"); });\n');
    const expected = { "src/node.mjs": { 5: 1 }, "src/view.ts": { 2: 1 } };
    assert.deepEqual(await coverageOf({ root: pkg, pkgDir: pkg, env: process.env }), expected);
    assert.deepEqual(await coverageOf({ root: pkg, pkgDir: pkg, env: process.env }), expected);
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof, passed: false, scripts }), /passing/);
    assert.deepEqual(await coverageOf({ root: pkg, pkgDir: pkg, env: process.env }), { "src/node.mjs": { 5: 1 } });
    recordBrowserCoverage({ pkgDir: pkg, proof, passed: true, scripts });
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof, passed: true, scripts: [{ ...scripts[0], sourceMap: undefined }] }), /source map/);
    assert.deepEqual(await coverageOf({ root: pkg, pkgDir: pkg, env: process.env }), { "src/node.mjs": { 5: 1 } });
  } finally {
    await removeTemp(temp);
  }
});

test("13.20 the survey folds in only the browser-proof entries whose file still exists in the package, leaving no entry for a file deleted or moved since its proof was recorded", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "survey-browser-gone-"));
  const pkg = path.join(temp, "keys");
  try {
    mkdirSync(path.join(pkg, "src"), { recursive: true });
    writeFileSync(path.join(pkg, "src/kept.ts"), "export const kept = 1;\n");
    writeFileSync(path.join(pkg, "survey-browser-coverage.json"), JSON.stringify({ "keys 2.1 the click answers": { "src/kept.ts": { 2: 1 }, "src/gone.ts": { 2: 1 } } }));
    assert.deepEqual(await coverageOf({ root: pkg, pkgDir: pkg, env: process.env }), { "src/kept.ts": { 2: 1 } });
  } finally {
    await removeTemp(temp);
  }
});

test("13.2 App records same-checkout Desktop functions from Node and browser proofs without admitting other stories", async () => {
  const temp = mkdtempSync(path.join(tmpdir(), "survey-desktop-"));
  const work = path.join(temp, "linked");
  mkdirSync(path.join(temp, "actual"));
  symlinkSync(path.join(temp, "actual"), work, "junction");
  const pkg = path.join(work, "packages/app");
  const write = (file, text) => {
    const full = path.join(work, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  try {
    const files = ["packages/app/src/frame.ts", "apps/desktop/src/main/args.ts", "packages/forest/src/view.ts", "packages/forest-world/src/view.ts", "packages/website/src/view.ts", "other/apps/desktop/src/main/args.ts", "apps/desktop/src/idle.ts"];
    const names = ["frame", "desktop", "forest", "world", "website", "outside", "idle"];
    const source = names.map(name => `function ${name}() { return 1; }`).join("\n") + "\nconsole.log(frame() + desktop() + forest() + world() + website() + outside());\n";
    for (const file of files) write(file, source);
    const bundlePath = path.join(work, "apps/desktop/dist/bundle.cjs");
    const sourceMap = { version: 3, sources: files.map(file => path.relative(path.dirname(bundlePath), path.join(work, file)).split(path.sep).join("/")), names: [], mappings: files.map((_, i) => i === 0 ? "AAAA" : "ACAA").join(";") };
    write("apps/desktop/dist/bundle.cjs", source + "//# sourceMappingURL=bundle.cjs.map\n");
    write("apps/desktop/dist/bundle.cjs.map", JSON.stringify(sourceMap));
    const coverageDir = path.join(work, "coverage");
    mkdirSync(coverageDir);
    assert.equal(execFileSync(process.execPath, ["--enable-source-maps", bundlePath], { env: { ...process.env, NODE_V8_COVERAGE: coverageDir }, encoding: "utf8" }).trim(), "6");
    const records = readdirSync(coverageDir).map(file => JSON.parse(readFileSync(path.join(coverageDir, file), "utf8")));
    const bundles = records.flatMap(record => record.result).filter(script => script.url.endsWith("bundle.cjs"));
    assert.equal(bundles.length, 1);
    const functions = bundles[0].functions;
    for (const name of names) assert.equal(functions.find(fn => fn.functionName === name).ranges[0].count, name === "idle" ? 0 : 1);
    const scripts = [{ bundlePath, source, sourceMap, functions }];
    const urls = [pathToFileURL(bundlePath).href, pathToFileURL(realpathSync(bundlePath)).href];
    for (const name of readdirSync(coverageDir)) {
      const file = path.join(coverageDir, name);
      const record = JSON.parse(readFileSync(file, "utf8"));
      const maps = record["source-map-cache"] ?? {};
      for (const url of Object.keys(maps)) if (url.endsWith("bundle.cjs")) {
        const map = maps[url];
        delete maps[url];
        maps[urls.find(candidate => candidate !== url)] = map;
      }
      writeFileSync(file, JSON.stringify(record));
    }
    const nodeSources = executedFiles(coverageDir);
    assert.equal([...nodeSources].filter(([file]) => file.endsWith(`${path.sep}frame.ts`)).reduce((sum, [, count]) => sum + count, 0), 1, "mapped Node execution survives an equivalent cache URL");
    const proof = "app 1.7 measured Desktop frame";
    const desktop = "../../apps/desktop/src/main/args.ts";
    const browser = { [desktop]: { 1: 1 }, "src/frame.ts": { 1: 1 } };
    assert.deepEqual(recordBrowserCoverage({ pkgDir: pkg, proof, passed: true, scripts }), browser);
    const foreign = functions.filter(fn => ["forest", "world", "website", "outside"].includes(fn.functionName));
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof: "app 2.1 foreign only", passed: true, scripts: [{ ...scripts[0], functions: foreign }] }), /no executed source functions/);
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof: "website 1.7 wrong story", passed: true, scripts }), /own story/);
    write("packages/app/src/run.test.mjs", 'import { test } from "node:test";\nimport { execFileSync } from "node:child_process";\nimport { fileURLToPath } from "node:url";\ntest("app 4.10 runs the Desktop bundle", () => { execFileSync(process.execPath, ["--enable-source-maps", fileURLToPath(new URL("../../.." + "/apps/desktop/dist/bundle.cjs", import.meta.url))]); });\n');
    write("apps/desktop/src/node.mjs", "export function answer() { return 7; }\n");
    write("apps/desktop/src/node.test.mjs", 'import { test } from "node:test";\nimport { answer } from "./node.mjs";\ntest("app 6.1 answers", () => { if (answer() !== 7) throw Error("wrong answer"); });\ntest("forest 9.1 foreign title", () => {});\ntest("8.1 ambiguous Desktop title", () => {});\n');
    const expected = { [desktop]: { 1: 1, 4: 1 }, "../../apps/desktop/src/node.mjs": { 6: 1 }, "src/frame.ts": { 1: 1, 4: 1 } };
    assert.deepEqual(await coverageOf({ root: work, pkgDir: pkg, env: process.env, log: line => assert.match(line, /: passed /) }), expected);
    assert.deepEqual(await coverageOf({ root: work, pkgDir: pkg, env: process.env }), expected);
    assert.throws(() => recordBrowserCoverage({ pkgDir: pkg, proof, passed: false, scripts }), /passing/);
    assert.deepEqual(await coverageOf({ root: work, pkgDir: pkg, env: process.env }), { [desktop]: { 4: 1 }, "../../apps/desktop/src/node.mjs": { 6: 1 }, "src/frame.ts": { 4: 1 } });
  } finally {
    await removeTemp(temp);
  }
});

const BREW = {
  "factory/plugins/brew/src/steep.mjs": "export function steep() {\n  return 3;\n}\n",
  "factory/plugins/brew/src/steep.test.mjs": 'import { test } from "node:test";\nimport { steep } from "./steep.mjs";\ntest("4.1 steeps", () => { if (steep() !== 3) throw Error("no"); });\n',
};

test("13.6 · storytree's command line mounts this plugin's coverage survey and test ratio, each run in the checkout it is called from, and a survey that fails is refused with its exit", async (t) => {
  const { standIn } = await reach(storytree, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const factory = fileURLToPath(new URL("../../..", import.meta.url));
  const composition = standIn({ parts: [], owners: [], graph: {} }, "verbs", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(composition.failed, {});
  const family = composition.parts.flat().find(({ name }) => name === "coverage");
  assert.deepEqual(family.verbs.map(({ command }) => command.name), ["survey", "ratio"]);
  const [survey, ratio] = family.verbs;
  for (const [name, value] of Object.entries(leaseHome(t))) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
  const { root } = checkout(t, {
    "packages/keys/src/work.mjs": "export function work() {\n  return 1;\n}\n",
    "packages/keys/src/work.test.mjs": 'import { test } from "node:test";\nimport { work } from "./work.mjs";\ntest("3.1 works", () => { if (work() !== 1) throw Error("no"); });\n',
  });
  const { text } = await ratio.act({}, { folder: root });
  assert.match(text, /packages\/keys\s+3\s+3\s+1\.00/);
  await survey.act({ packages: ["keys"] }, { folder: root });
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "packages/keys/survey-coverage.json"), "utf8")), { "src/work.mjs": { 3: 1 } });
  const empty = mkdtempSync(path.join(tmpdir(), "coverage-verb-"));
  t.after(() => removeTemp(empty));
  await assert.rejects(survey.act({}, { folder: empty }), /survey-coverage\.mjs exited 1/);
});

test("13.9 the coverage survey takes a package as packages/<name> or <name> and a plugin of the checkout as factory/plugins/<name>, and refuses any other name before it takes the heavy-run lock, naming the forms", async (t) => {
  const { root } = checkout(t, {
    "packages/keys/src/work.mjs": "export function work() {\n  return 1;\n}\n",
    "packages/keys/src/work.test.mjs": 'import { test } from "node:test";\nimport { work } from "./work.mjs";\ntest("3.1 works", () => { if (work() !== 1) throw Error("no"); });\n',
    ...BREW,
  });
  const script = fileURLToPath(new URL("survey-coverage.mjs", import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const lease = leaseHome(t);
  const survey = (...names) => spawnSync(process.execPath, ["--import", tsx, script, "--", ...names], { cwd: root, env: { ...process.env, ...lease, STORYTREE_CHECKOUT: storytree }, encoding: "utf8" });
  assert.deepEqual(packagesNamed(root, ["packages/keys/", "keys//", "packages\\keys\\"]), Array(3).fill(path.join(root, "packages", "keys")));
  const pathForm = survey("packages\\keys");
  assert.equal(pathForm.status, 0, pathForm.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "packages/keys/survey-coverage.json"), "utf8")), { "src/work.mjs": { 3: 1 } });
  assert.deepEqual(packagesNamed(root, ["factory/plugins/brew", "factory/plugins/brew/"]), Array(2).fill(path.join(root, "factory", "plugins", "brew")));
  const pluginForm = survey("factory/plugins/brew");
  assert.equal(pluginForm.status, 0, pluginForm.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "factory/plugins/brew/survey-coverage.json"), "utf8")), { "src/steep.mjs": { 4: 1 } });
  for (const wrong of ["brew", "plugins/brew", "factory/brew", "factory/plugins/nope", "factory/plugins/", "factory/plugins/brew/src"]) {
    const refused = survey("keys", wrong);
    assert.equal(refused.status, 2, `${wrong}\n${refused.stdout}${refused.stderr}`);
    assert.match(refused.stderr, /factory\/plugins\/<name>/, wrong);
    assert.match(refused.stderr, /packages\/<name>/, wrong);
    assert.doesNotMatch(refused.stdout, /test Postgres|keys|brew/, wrong);
  }
  for (const wrong of ["packages/nope", "src/keys", "packages/"]) {
    const refused = survey("keys", wrong);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /no package/);
    assert.match(refused.stderr, /coverage survey \[-- <package> …\]/);
    assert.doesNotMatch(refused.stdout, /test Postgres|keys/);
  }
});

test("13.25 · storytree coverage survey with no package named surveys the checkout's plugins with its packages", (t) => {
  const work = {
    "packages/keys/src/work.mjs": "export function work() {\n  return 1;\n}\n",
    "packages/keys/src/work.test.mjs": 'import { test } from "node:test";\nimport { work } from "./work.mjs";\ntest("3.1 works", () => { if (work() !== 1) throw Error("no"); });\n',
  };
  const script = fileURLToPath(new URL("survey-coverage.mjs", import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const lease = leaseHome(t);
  const survey = (root) => spawnSync(process.execPath, ["--import", tsx, script], { cwd: root, env: { ...process.env, ...lease, STORYTREE_CHECKOUT: storytree }, encoding: "utf8" });
  const map = (root, folder) => JSON.parse(readFileSync(path.join(root, folder, "survey-coverage.json"), "utf8"));

  const { root } = checkout(t, { ...work, ...BREW });
  const both = survey(root);
  assert.equal(both.status, 0, both.stderr);
  assert.deepEqual(map(root, "packages/keys"), { "src/work.mjs": { 3: 1 } }, both.stdout);
  assert.deepEqual(map(root, "factory/plugins/brew"), { "src/steep.mjs": { 4: 1 } }, both.stdout);

  const { root: plain } = checkout(t, work);
  const packagesOnly = survey(plain);
  assert.equal(packagesOnly.status, 0, packagesOnly.stderr);
  assert.deepEqual(map(plain, "packages/keys"), { "src/work.mjs": { 3: 1 } });
});

test("13.27 · storytree coverage survey leaves the map of a package with a test file that did not pass as it was, writes none where there was none, names each file that did not pass, still writes the map of a package surveyed after them and exits non-zero", (t) => {
  const passing = (number) => `import { test } from "node:test";\nimport { work } from "./work.mjs";\ntest("${number}.1 works", () => { if (work() !== 1) throw Error("no"); });\n`;
  const failing = (number) => `import { test } from "node:test";\ntest("${number}.1 fails", () => { throw Error("proof failed"); });\n`;
  const source = "export function work() {\n  return 1;\n}\n";
  const before = '{"src/work.mjs":{"3":1},"src/hooks.mjs":{"22":1}}';
  const { root } = checkout(t, {
    "packages/kept/src/work.mjs": source,
    "packages/kept/src/pass.test.mjs": passing(3),
    "packages/kept/src/a-fail.test.mjs": failing(22),
    "packages/kept/src/z-fail.test.mjs": failing(23),
    "packages/kept/survey-coverage.json": before,
    "packages/fresh/src/work.mjs": source,
    "packages/fresh/src/pass.test.mjs": passing(3),
    "packages/fresh/src/fail.test.mjs": failing(22),
    ...BREW,
  });
  const script = fileURLToPath(new URL("survey-coverage.mjs", import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const run = spawnSync(process.execPath, ["--import", tsx, script, "--", "kept", "fresh", "factory/plugins/brew"], { cwd: root, env: { ...process.env, ...leaseHome(t), STORYTREE_CHECKOUT: storytree }, encoding: "utf8" });
  const said = `${run.stdout}${run.stderr}`;
  const errors = run.stderr.replaceAll("\\", "/");
  const written = (file) => existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : null;
  const brew = written("factory/plugins/brew/survey-coverage.json");
  assert.deepEqual({
    exitedNonZero: run.status > 0,
    kept: written("packages/kept/survey-coverage.json"),
    fresh: written("packages/fresh/survey-coverage.json"),
    brew: brew === null ? null : JSON.parse(brew),
    named: [
      "packages/kept/src/a-fail.test.mjs",
      "packages/kept/src/pass.test.mjs",
      "packages/kept/src/z-fail.test.mjs",
      "packages/fresh/src/fail.test.mjs",
      "packages/fresh/src/pass.test.mjs",
      "factory/plugins/brew/src/steep.test.mjs",
    ].filter((file) => errors.includes(file)),
  }, {
    exitedNonZero: true,
    kept: before,
    fresh: null,
    brew: { "src/steep.mjs": { 4: 1 } },
    named: ["packages/kept/src/a-fail.test.mjs", "packages/kept/src/z-fail.test.mjs", "packages/fresh/src/fail.test.mjs"],
  }, said);
});

test("13.28 · the coverage survey runs a numbered *.browser.test.ts file on Browser pictures' runner, credits the files it executes as it credits a node test's, and names one that does not pass without crediting it", async () => {
  const work = realpathSync(mkdtempSync(path.join(tmpdir(), "survey-runner-")));
  const pkg = path.join(work, "keys");
  try {
    mkdirSync(path.join(pkg, "src"), { recursive: true });
    mkdirSync(path.join(work, "node_modules/@playwright"), { recursive: true });
    symlinkSync(path.join(storytree, "packages/browser-pictures/node_modules/@playwright/test"), path.join(work, "node_modules/@playwright/test"), "junction");
    const write = (file, text) => writeFileSync(path.join(pkg, file), text);
    write("package.json", JSON.stringify({ name: "keys", type: "module" }));
    write("src/work.mjs", "export function work() {\n  return 1;\n}\n");
    write("src/steep.ts", "export function steep(n: number): number {\n  return n + 1;\n}\n");
    write("src/idle.mjs", "export function idle() {\n  return 0;\n}\n");
    write("src/failed.mjs", "export function failed() {\n  return 9;\n}\n");
    write("src/view.browser.test.ts", [
      'import { expect, test } from "@playwright/test";',
      'import { steep } from "./steep.js";',
      'import { work } from "./work.mjs";',
      'test("4.1 works", () => { expect(work()).toBe(1); });',
      'test("keys 6.1 steeps", () => { expect(steep(1)).toBe(2); });',
      "",
    ].join("\n"));
    write("src/failed.browser.test.ts", 'import { expect, test } from "@playwright/test";\nimport { failed } from "./failed.mjs";\ntest("9.1 fails after execution", () => { expect(failed()).toBe(0); });\n');
    const failures = [];
    const map = await coverageOf({ root: pkg, pkgDir: pkg, env: process.env, failed: (file) => failures.push(file.replaceAll("\\", "/")) });
    assert.deepEqual({ map, failures }, { map: { "src/steep.ts": { 4: 1, 6: 1 }, "src/work.mjs": { 4: 1, 6: 1 } }, failures: ["src/failed.browser.test.ts"] });
  } finally {
    await removeTemp(work);
  }
});

test("13.30 · while another run holds the worktree's run slot, a coverage survey that starts its own test Postgres waits holding the heavy-run lock, names that run's pid and what it runs and starts no test Postgres, and once the slot is released holds it itself while its tests run, writes its map, exits 0 and leaves the slot free; one given STORYTREE_TEST_PG_URL does not wait", async (t) => {
  const { root } = checkout(t, {
    "packages/keys/src/work.mjs": "export function work() {\n  return 1;\n}\n",
    "packages/keys/src/work.test.mjs": [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
      'import { test } from "node:test";',
      'import { work } from "./work.mjs";',
      'const slot = new URL("../../../.pgtest/run.json", import.meta.url);',
      'test("3.1 works", () => { writeFileSync(new URL("../../../holder.json", import.meta.url), existsSync(slot) ? readFileSync(slot) : "null"); if (work() !== 1) throw Error("no"); });',
      "",
    ].join("\n"),
  });
  const script = fileURLToPath(new URL("survey-coverage.mjs", import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  const lease = leaseHome(t);
  for (const [name, value] of Object.entries(lease)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
  const own = Object.fromEntries(Object.entries({ ...process.env, ...lease, STORYTREE_CHECKOUT: storytree }).filter(([name]) => !name.startsWith("STORYTREE_TEST_PG_") && name !== "STORYTREE_HEAVY_LOCK_HOLDER"));
  const mapFile = path.join(root, "packages/keys/survey-coverage.json");
  const started = [];
  const survey = (env) => {
    const child = startNode(["--import", tsx, script, "--", "keys"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    const run = { child, said: "", closed: false };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (run.said += chunk));
    child.on("close", () => (run.closed = true));
    run.until = (check, budget, what) => waitUntil(check, budget, what).catch((error) => assert.fail(`${error.message}\n${run.said}`));
    run.end = () => run.until(() => run.closed, 180_000, "the survey to end");
    started.push(run);
    return run;
  };
  const what = "files: packages/keys/src/work.test.mjs";
  const slot = await takeWorktreeRun(path.join(root, ".pgtest"), { what });
  try {
    const given = survey({ ...own, STORYTREE_TEST_PG_URL: process.env.STORYTREE_TEST_PG_URL });
    await given.end();
    assert.equal(given.child.exitCode, 0, given.said);
    assert.deepEqual(JSON.parse(readFileSync(mapFile, "utf8")), { "src/work.mjs": { 3: 1 } }, given.said);
    rmSync(mapFile);

    const run = survey(own);
    const waiting = new RegExp(`waiting .*\\bpid ${process.pid}\\b.*${what.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    const startedPostgres = () => /test Postgres:/.test(run.said) || existsSync(path.join(root, ".pgtest", "data"));
    await run.until(() => waiting.test(run.said) || startedPostgres() || run.closed, 120_000, "the survey to say it waits for the worktree's other run");
    assert.match(run.said, waiting);
    await quietFor(() => startedPostgres() || run.closed, 3_000, "a test Postgres start or the survey's end, while the slot was held,").catch((error) => assert.fail(`${error.message}\n${run.said}`));
    assert.match(String(await heavyLockBusy(lease.STORYTREE_HOME)), new RegExp(`held by .*\\(pid ${run.child.pid},`), run.said);

    await slot.release();
    await run.end();
    assert.equal(run.child.exitCode, 0, run.said);
    assert.deepEqual(JSON.parse(readFileSync(mapFile, "utf8")), { "src/work.mjs": { 3: 1 } }, run.said);
    assert.equal(JSON.parse(readFileSync(path.join(root, "holder.json"), "utf8"))?.pid, run.child.pid, `the slot's holder while the survey's tests ran\n${run.said}`);
    assert.equal(existsSync(path.join(root, ".pgtest", "run.json")), false, run.said);
  } finally {
    await slot.release();
    for (const run of started) {
      await run.end().catch(() => {});
      if (!run.closed) run.child.kill("SIGKILL");
    }
  }
});
