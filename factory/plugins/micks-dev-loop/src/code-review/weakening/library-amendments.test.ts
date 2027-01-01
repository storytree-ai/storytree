import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import * as codeReview from "../index.js";
import type { Brief } from "../index.js";
import { withLibrary } from "../testing/pg.js";
import { branchCheckout } from "../testing/review-fixtures.js";

const MAP_PACKAGE = "packages/map/package.json";
const MAP_TEST = "packages/map/src/draw.test.mjs";
const PANEL_PACKAGE = "packages/map-panels/package.json";
const PANEL_TEST = "packages/map-panels/src/panel.test.mjs";
const AMENDED_RECORD = "contract_6d3ec32eeaba";
const RETIRED_RECORD = "contract_0a1b2c3d4e5f";
const MAP_BEFORE = [
  "import assert from \"node:assert/strict\";",
  "import { describe, test } from \"node:test\";",
  "test(\"8.15 · draws the islands\", () => { assert.equal(islands(), 5); assert.equal(shores(), 9); });",
  "describe(\"8.15 · draws in a suite\", () => { test(\"keeps the shore\", () => { assert.equal(shore(), \"sand\"); assert.equal(tide(), 2); }); });",
  "test(\"8.16 · draws the old glass\", () => { assert.equal(glass(), 0.4); });",
  "test(\"8.17 · draws the sea\", () => { assert.equal(sea(), \"blue\"); assert.equal(waves(), 3); });",
  "test(\"draws nothing\", () => { assert.equal(nothing(), null); assert.equal(empty(), 0); });",
].join("\n") + "\n";
const MAP_AFTER = MAP_BEFORE
  .replace(" assert.equal(shores(), 9);", "")
  .replace(" assert.equal(tide(), 2);", "")
  .replace("test(\"8.16 · draws the old glass\", () => { assert.equal(glass(), 0.4); });\n", "")
  .replace(" assert.equal(waves(), 3);", "")
  .replace(" assert.equal(empty(), 0);", "");
const PANEL_BEFORE = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  "test(\"8.15 · draws the panel\", () => { assert.equal(panel(), \"open\"); assert.equal(rows(), 4); });",
].join("\n") + "\n";
const PANEL_AFTER = PANEL_BEFORE.replace(" assert.equal(rows(), 4);", "");

function write(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

function storiedCheckout(): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-library-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, {
    [MAP_PACKAGE]: JSON.stringify({ name: "@t/map", type: "module", story: "story_map" }),
    [PANEL_PACKAGE]: JSON.stringify({ name: "@t/map-panels", type: "module", story: "story_panels" }),
    [MAP_TEST]: MAP_BEFORE,
    [PANEL_TEST]: PANEL_BEFORE,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, { [MAP_TEST]: MAP_AFTER, [PANEL_TEST]: PANEL_AFTER });
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

const AMENDED = [
  { contract: "8.15", record: AMENDED_RECORD, story: "story_map", retired: false },
  { contract: "8.16", record: RETIRED_RECORD, story: "story_map", retired: true },
];

const occurrences = (text: string, part: string): number => text.split(part).length - 1;
const listed = (weakenings: readonly { file: string; kind: string; test: string }[]) =>
  weakenings.map(({ file, kind, test: title }) => ({ file, kind, test: title })).sort((a, b) => `${a.file} ${a.kind} ${a.test}`.localeCompare(`${b.file} ${b.kind} ${b.test}`));

const failingOld = (failing: Record<string, string[]>) => async (root: string, tests: readonly string[]) => {
  const file = tests[0]!;
  const old = { [MAP_TEST]: MAP_BEFORE, [PANEL_TEST]: PANEL_BEFORE }[file];
  const fails = readFileSync(join(root, file), "utf8") === old ? (failing[file] ?? []).map((title, index) => `${file}:${3 + index}:1 ${title}`) : [];
  return { passed: fails.length === 0, ms: 1, failing: fails };
};

test("25.7 · given contracts amended and retired in the library on one story, the report lists one weakening per contract, anchored on line 1 of the package.json naming that story and naming the contract, its record and each test weakened under it once; same-numbered tests in another story's package, tests under other contracts and unnumbered tests are listed as before, and a failing replay folds in only when every test it fails is under such a contract", async () => {
  const { dir, base } = storiedCheckout();
  try {
    const report = await codeReview.weakeningReport(dir, base, { run: failingOld({}), amended: AMENDED });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(listed(report.weakenings), listed([
      { file: MAP_PACKAGE, kind: "amended", test: "8.15" },
      { file: MAP_PACKAGE, kind: "amended", test: "8.16" },
      { file: MAP_TEST, kind: "removed", test: "8.17 · draws the sea" },
      { file: MAP_TEST, kind: "removed", test: "draws nothing" },
      { file: PANEL_TEST, kind: "removed", test: "8.15 · draws the panel" },
    ]));
    const folded = (contract: string) => report.weakenings.find(({ kind, test: title }) => kind === "amended" && title === contract)!;
    assert.deepEqual([folded("8.15").line, folded("8.15").contract, folded("8.16").line, folded("8.16").contract], [1, "8.15", 1, "8.16"]);

    const amended = folded("8.15").what;
    assert.match(amended, /8\.15/);
    assert.ok(amended.includes(AMENDED_RECORD), amended);
    assert.match(amended, /amended in the library/);
    assert.doesNotMatch(amended, /retired/);
    assert.equal(occurrences(amended, "8.15 · draws the islands"), 1, amended);
    assert.equal(occurrences(amended, "keeps the shore"), 1, amended);
    for (const other of ["8.15 · draws the panel", "8.17 · draws the sea", "draws nothing", "8.16 · draws the old glass"]) assert.ok(!amended.includes(other), amended);

    const retired = folded("8.16").what;
    assert.match(retired, /8\.16/);
    assert.ok(retired.includes(RETIRED_RECORD), retired);
    assert.match(retired, /retired from the library/);
    assert.equal(occurrences(retired, "8.16 · draws the old glass"), 1, retired);

    const replayed = await codeReview.weakeningReport(dir, base, {
      run: failingOld({ [MAP_TEST]: ["8.15 · draws the islands", "keeps the shore"], [PANEL_TEST]: ["8.15 · draws the panel"] }),
      amended: AMENDED,
    });
    assert.ok(replayed.ran, JSON.stringify(replayed));
    assert.deepEqual(replayed.weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title }) => ({ file, title })), [{ file: PANEL_TEST, title: "8.15 · draws the panel" }]);
    assert.equal(occurrences(replayed.weakenings.find(({ kind, test: title }) => kind === "amended" && title === "8.15")!.what, "8.15 · draws the islands"), 1);

    const mixed = await codeReview.weakeningReport(dir, base, { run: failingOld({ [MAP_TEST]: ["8.15 · draws the islands", "8.17 · draws the sea"] }), amended: AMENDED });
    assert.ok(mixed.ran, JSON.stringify(mixed));
    assert.deepEqual(mixed.weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title }) => ({ file, title })), [{ file: MAP_TEST, title: "8.15 · draws the islands" }]);
  } finally {
    await removeTemp(dir);
  }
});

test("25.7 · a review brief's pending contracts and retired contracts become library amendments numbered from their titles with their capability's story, leaving out a contract not pending, a plugin's, one with no capability or one the brief does not list, and one whose title has no number", () => {
  const brief: Brief = {
    project: "storytree", change: "increment_demo", iteration: 1, diff: "", packages: ["packages/map"], checks: [], earlier: [], judge: [],
    capabilities: [
      { id: "capability_map", title: "8 · Drawing", story: { id: "story_map", title: "Map" } },
      { id: "capability_panels", title: "12 · Panels", story: { id: "story_panels", title: "Panels" } },
      { id: "capability_review", title: "25 · Weakened-test report", story: { id: "story_review", title: "Review" } },
    ],
    contracts: [
      { id: AMENDED_RECORD, title: "8.15 · draws the islands", description: "Rewritten.", pending: true, capability: "capability_map" },
      { id: "contract_panels30", title: "12.30 · draws the panel rows", pending: true, capability: "capability_panels" },
      { id: "contract_kept", title: "8.17 · draws the sea", capability: "capability_map" },
      { id: "contract_plugin", title: "25.5 · folds a plan", pending: true, capability: "capability_review", plugin: "micks-dev-loop" },
      { id: "contract_lostcap", title: "9.1 · draws the sky", pending: true, capability: "capability_gone" },
      { id: "contract_nocap", title: "3.2 · draws the stars", pending: true },
      { id: "contract_nonum", title: "draws the moon", pending: true, capability: "capability_map" },
    ],
    retired: [
      { id: RETIRED_RECORD, title: "8.16 · draws the old glass", reason: "Glass is gone.", capability: "capability_map" },
      { id: "contract_oldnocap", title: "8.18 · draws the old rim", reason: "Rim is gone." },
      { id: "contract_oldlost", title: "8.19 · draws the old shelf", reason: "Shelf is gone.", capability: "capability_gone" },
    ],
  };
  const byRecord = <T extends { record: string }>(list: readonly T[]) => [...list].sort((a, b) => a.record.localeCompare(b.record));
  assert.deepEqual(byRecord(codeReview.libraryAmendments(brief)), byRecord([
    { contract: "8.15", record: AMENDED_RECORD, story: "story_map", retired: false },
    { contract: "12.30", record: "contract_panels30", story: "story_panels", retired: false },
    { contract: "8.16", record: RETIRED_RECORD, story: "story_map", retired: true },
  ]));
});

const SESSIONS_PACKAGE = "packages/session-management/package.json";
const CLI_PACKAGE = "packages/cli/package.json";
const CLI_TEST = "packages/cli/src/prep-wake.test.ts";
const WAKE_TITLE = "18.5 · the voice listener runs `schedule prep-wake <ids> --held <why>` and is not refused";
const LISTS_TITLE = "18.6 · lists the ids it woke";
const CLI_BEFORE = [
  "import assert from \"node:assert/strict\";",
  "import { test } from \"node:test\";",
  `test(${JSON.stringify(WAKE_TITLE)}, () => { assert.equal(wake(), \"voice run 7 holds the box\"); const asked = argv(); assert.equal(asked.at(-1), \"brief\"); });`,
  `test(${JSON.stringify(LISTS_TITLE)}, () => { assert.equal(listed(), 3); });`,
].join("\n") + "\n";
const CLI_AFTER = CLI_BEFORE.replace("const asked = argv(); assert.equal(asked.at(-1), \"brief\");", "for (const asked of argvs()) assert.equal(asked.at(-1), \"brief\");");
const SESSIONS_AMENDED = [{ contract: "18.5", record: "contract_82b24867e6fa", story: "story_sessions", retired: false }];

function frontDoorCheckout(cliPackage: Record<string, unknown>, after = CLI_AFTER): { dir: string; base: string } {
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-library-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, {
    [SESSIONS_PACKAGE]: JSON.stringify({ name: "@t/session-management", type: "module", story: "story_sessions" }),
    [CLI_PACKAGE]: JSON.stringify({ name: "@t/cli", type: "module", story: "story_cli", ...cliPackage }),
    [CLI_TEST]: CLI_BEFORE,
  });
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD").trim();
  write(dir, { [CLI_TEST]: after });
  git("add", "-A");
  git("commit", "-qm", "change");
  return { dir, base };
}

const failingCli = (failing: string[]) => async (root: string, tests: readonly string[]) => {
  const file = tests[0]!;
  const fails = readFileSync(join(root, file), "utf8") === CLI_BEFORE ? failing.map((title, index) => `${file}:${3 + index}:1 ${title}`) : [];
  return { passed: fails.length === 0, ms: 1, failing: fails };
};

const failsOnChange = (weakenings: readonly { file: string; kind: string; test: string }[]) => weakenings.filter(({ kind }) => kind === "fails-on-change").map(({ file, test: title }) => ({ file, title }));

for (const [how, depends] of [["dependencies", { dependencies: { "@t/session-management": "workspace:*" } }], ["devDependencies", { devDependencies: { "@t/session-management": "workspace:*" } }]] as const) {
  test(`25.7 · a front door's test file whose origin/main version fails only in its test under a contract amended in the library, in a package listing the story's package in its ${how}, folds into that amendment's one weakening naming the test once as its origin/main version failing, with no fails-on-change of its own`, async () => {
    const { dir, base } = frontDoorCheckout(depends);
    try {
      const report = await codeReview.weakeningReport(dir, base, { run: failingCli([WAKE_TITLE]), amended: SESSIONS_AMENDED });
      assert.ok(report.ran, JSON.stringify(report));
      assert.deepEqual(failsOnChange(report.weakenings), [], JSON.stringify(report.weakenings));
      const amended = report.weakenings.filter(({ kind }) => kind === "amended");
      assert.deepEqual(amended.map(({ file, test: title }) => ({ file, title })), [{ file: SESSIONS_PACKAGE, title: "18.5" }], JSON.stringify(report.weakenings));
      assert.equal(occurrences(amended[0]!.what, `"${WAKE_TITLE}"`), 1, amended[0]!.what);
      assert.match(amended[0]!.what, /its origin\/main version fails on the change's code/);
      assert.ok(amended[0]!.what.includes("contract_82b24867e6fa"), amended[0]!.what);
    } finally {
      await removeTemp(dir);
    }
  });
}

test("25.7 · a front door's test file whose origin/main version fails a test under a kept contract as well as one under the amended contract stands as its own fails-on-change, and the amendment does not name the amended test as failing", async () => {
  const { dir, base } = frontDoorCheckout({ dependencies: { "@t/session-management": "workspace:*" } });
  try {
    const report = await codeReview.weakeningReport(dir, base, { run: failingCli([WAKE_TITLE, LISTS_TITLE]), amended: SESSIONS_AMENDED });
    assert.ok(report.ran, JSON.stringify(report));
    const own = report.weakenings.filter(({ kind }) => kind === "fails-on-change");
    assert.deepEqual(own.map(({ file }) => file), [CLI_TEST], JSON.stringify(report.weakenings));
    assert.ok(own[0]!.what.includes(`"${LISTS_TITLE}"`), own[0]!.what);
    for (const { what } of report.weakenings.filter(({ kind }) => kind === "amended")) assert.doesNotMatch(what, /origin\/main version fails/, what);
  } finally {
    await removeTemp(dir);
  }
});

test("25.7 · a front door's test file in a package listing the story's package, whose assertion is removed outright under a contract amended in the library and whose origin/main version fails nothing, is listed as its own removed weakening, not folded into the amendment", async () => {
  const { dir, base } = frontDoorCheckout({ dependencies: { "@t/session-management": "workspace:*" } }, CLI_BEFORE.replace(" const asked = argv(); assert.equal(asked.at(-1), \"brief\");", ""));
  try {
    const report = await codeReview.weakeningReport(dir, base, { run: failingCli([]), amended: SESSIONS_AMENDED });
    assert.ok(report.ran, JSON.stringify(report));
    assert.deepEqual(report.weakenings.map(({ file, kind, test: title }) => ({ file, kind, title })), [{ file: CLI_TEST, kind: "removed", title: WAKE_TITLE }], JSON.stringify(report.weakenings));
  } finally {
    await removeTemp(dir);
  }
});

const STANDIN = "plugins/map-standin";
const STANDIN_PACKAGE = `${STANDIN}/package.json`;
const STANDIN_TEST = `${STANDIN}/src/draw.test.mjs`;
const OTHERS = ["plugins/panels-standin", "plugins/extra", "plugins/unlinked", "plugins/unstoried"] as const;

interface Plugin { readonly standsFor?: string; readonly holds?: readonly string[]; readonly test: string; readonly before: string; readonly after: string }

function factoryCheckout(plugins: Record<string, Plugin>): { dir: string; storytree: string } {
  const storytree = mkdtempSync(join(tmpdir(), "qa-weakening-linked-"));
  write(storytree, {
    [MAP_PACKAGE]: JSON.stringify({ name: "@t/map", type: "module", story: "story_map" }),
    [PANEL_PACKAGE]: JSON.stringify({ name: "@t/map-panels", type: "module", story: "story_panels" }),
    "packages/unstoried/package.json": JSON.stringify({ name: "@t/unstoried", type: "module" }),
  });
  const dir = mkdtempSync(join(tmpdir(), "qa-weakening-factory-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  git("init", "-q");
  write(dir, { ".gitignore": "/storytree\n" });
  for (const [folder, { standsFor, holds, test: file, before }] of Object.entries(plugins)) {
    const contracts = (holds ?? []).map((title) => ({ title, description: "The plugin's own.", proof: { by: "test-criterion", reason: "A test can read it." } }));
    write(dir, {
      [`${folder}/package.json`]: JSON.stringify({ name: `@t/${folder.split("/")[1]}`, type: "module", storytree: { interface: 1, plan: "./plan.json", ...(standsFor === undefined ? {} : { for: standsFor }) } }),
      [`${folder}/plan.json`]: JSON.stringify({ story: { title: "Own", description: "Its own." }, capabilities: [{ title: "8 · Own", description: "Its own.", proposed: false, contracts }] }),
      [file]: before,
    });
  }
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  for (const { test: file, after } of Object.values(plugins)) write(dir, { [file]: after });
  git("commit", "-qam", "change");
  symlinkSync(storytree, join(dir, "storytree"), "junction");
  return { dir, storytree };
}

const BASE_CAPABILITY = { id: "capability_map", title: "8 · Drawing", story: { id: "story_map", title: "Map" } };

async function factoryReport(factory: string, contracts: Brief["contracts"], retired: NonNullable<Brief["retired"]>) {
  const own = branchCheckout();
  let shown: Awaited<ReturnType<typeof codeReview.briefWithReports>> | undefined;
  try {
    await withLibrary(async (library, storytree) => {
      const story = await library.addStory({ title: "Map" });
      const capability = await library.addCapability({ title: "8 · Drawing", story: story.id });
      const arc = await workRecords(library).createArc({ title: "Draw", intent: "Draw it", endState: "Drawn", stories: [story.id] });
      const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Draw", objective: "Draw it", body: "Draw it.", capabilities: [capability.id] });
      const issued = await (await codeReview.openReviews(storytree)).brief(library, increment.id, codeReview.worktreeChange(own), undefined, undefined, [codeReview.worktreeChange(factory)]);
      const brief: Brief = { ...issued, capabilities: [BASE_CAPABILITY], contracts, retired };
      shown = await codeReview.briefWithReports(storytree, brief, own, { run: async () => ({ passed: true, ms: 1, failing: [] }) });
    });
  } finally {
    await removeTemp(own);
  }
  assert.deepEqual(shown!.weakenings!.outside.map(({ folder }) => folder), [factory]);
  const report = shown!.weakenings!.outside[0]!.report;
  assert.ok(report.ran, JSON.stringify(report));
  return { text: shown!.text, weakenings: report.weakenings };
}

const pending = (record: string, title: string) => ({ id: record, title, description: "Rewritten.", pending: true as const, capability: BASE_CAPABILITY.id });

test("25.24 · in a factory checkout read beside the change, tests weakened under a base contract amended or retired in the library fold into one weakening per contract on line 1 of the package.json of the plugin standing in for the package that names its story, naming the contract, its record and each test once, while same-numbered tests in plugins standing in for another package, for none, for a package not there or for one naming no story, and the stand-in's tests under no such contract, are listed as before", async () => {
  const panel = { before: PANEL_BEFORE, after: PANEL_AFTER };
  const { dir, storytree } = factoryCheckout({
    [STANDIN]: { standsFor: "map", test: STANDIN_TEST, before: MAP_BEFORE, after: MAP_AFTER },
    "plugins/panels-standin": { standsFor: "map-panels", test: "plugins/panels-standin/src/panel.test.mjs", ...panel },
    "plugins/extra": { test: "plugins/extra/src/panel.test.mjs", ...panel },
    "plugins/unlinked": { standsFor: "gone", test: "plugins/unlinked/src/panel.test.mjs", ...panel },
    "plugins/unstoried": { standsFor: "unstoried", test: "plugins/unstoried/src/panel.test.mjs", ...panel },
  });
  try {
    const { text, weakenings } = await factoryReport(
      dir,
      [pending(AMENDED_RECORD, "8.15 · draws the islands")],
      [{ id: RETIRED_RECORD, title: "8.16 · draws the old glass", reason: "Glass is gone.", capability: BASE_CAPABILITY.id }],
    );
    assert.deepEqual(listed(weakenings), listed([
      { file: STANDIN_PACKAGE, kind: "amended", test: "8.15" },
      { file: STANDIN_PACKAGE, kind: "amended", test: "8.16" },
      { file: STANDIN_TEST, kind: "removed", test: "8.17 · draws the sea" },
      { file: STANDIN_TEST, kind: "removed", test: "draws nothing" },
      ...OTHERS.map((folder) => ({ file: `${folder}/src/panel.test.mjs`, kind: "removed", test: "8.15 · draws the panel" })),
    ]));
    const folded = (contract: string) => weakenings.find(({ kind, test: title }) => kind === "amended" && title === contract)!;
    assert.deepEqual([folded("8.15").line, folded("8.15").contract, folded("8.16").line, folded("8.16").contract], [1, "8.15", 1, "8.16"]);
    assert.equal(folded("8.15").what, `contract 8.15 (${AMENDED_RECORD}) is amended in the library, and the change weakens the tests under it: "8.15 · draws the islands" (\`assert.equal(shores(), 9)\` is gone, and no assertion on \`shores()\` replaces it), "keeps the shore" (\`assert.equal(tide(), 2)\` is gone, and no assertion on \`tide()\` replaces it)`);
    const retired = folded("8.16").what;
    assert.ok(retired.startsWith(`contract 8.16 (${RETIRED_RECORD}) is retired from the library, and the change weakens the tests under it: "8.16 · draws the old glass" (`), retired);
    assert.equal(occurrences(retired, "8.16 · draws the old glass"), 1, retired);
    for (const contract of ["8.15", "8.16"]) assert.ok(text.includes(folded(contract).what), text);
  } finally {
    await removeTemp(dir);
    await removeTemp(storytree);
  }
});

test("25.24 · in a factory checkout, a weakened test under a number the stand-in's own plan.json holds is listed on its test file as before though a base contract of that number is amended, while the amended base number its plan does not hold folds into that contract's one weakening", async () => {
  const { dir, storytree } = factoryCheckout({
    [STANDIN]: { standsFor: "map", holds: ["8.17 · the stand-in's own sea"], test: STANDIN_TEST, before: MAP_BEFORE, after: MAP_AFTER },
  });
  try {
    const { weakenings } = await factoryReport(dir, [pending(AMENDED_RECORD, "8.15 · draws the islands"), pending("contract_5ea5ea5ea5ea", "8.17 · draws the sea")], []);
    assert.deepEqual(listed(weakenings), listed([
      { file: STANDIN_PACKAGE, kind: "amended", test: "8.15" },
      { file: STANDIN_TEST, kind: "deleted", test: "8.16 · draws the old glass" },
      { file: STANDIN_TEST, kind: "removed", test: "8.17 · draws the sea" },
      { file: STANDIN_TEST, kind: "removed", test: "draws nothing" },
    ]));
  } finally {
    await removeTemp(dir);
    await removeTemp(storytree);
  }
});
