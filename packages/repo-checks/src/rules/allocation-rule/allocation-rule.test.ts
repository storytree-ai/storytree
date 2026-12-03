// Capability 10 · The allocation rule
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { allocationProblems, misdeclaredCode, unallocatedCode, undeclaredCode } from "./allocation-rule.js";

function plant(t: TestContext, files: Record<string, string>): string {
  const at = mkdtempSync(path.join(tmpdir(), "allocation-"));
  t.after(() => removeTemp(at));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    writeFileSync(path.join(at, file), text);
  }
  return at;
}

const SHOP = {
  "packages/shop/package.json": JSON.stringify({ name: "@x/shop" }),
  "packages/shop/src/cart.ts": "export const add = (a: number, b: number) => a + b;\n",
  "packages/shop/src/cart.test.ts": 'import { test } from "node:test";\nimport { add } from "./cart.js";\ntest("1.1 · adds", () => add(1, 2));\n',
  "packages/shop/src/refund.ts": "export const refund = () => 0;\nexport const again = 1;\n",
};

test("10.1 · a story package's source file no numbered test reaches fails, named with the three ways out; reached, it passes", async (t: TestContext) => {
  const left = plant(t, SHOP);
  assert.deepEqual(await unallocatedCode(left, ["shop"]), [{ file: "packages/shop/src/refund.ts", lines: 2 }]);
  const [problem = "", ...rest] = await allocationProblems(left, ["shop"]);
  assert.deepEqual(rest, []);
  assert.match(problem, /packages\/shop\/src\/refund\.ts \(2 lines\)/);
  assert.match(problem, /number a test that reaches it/);
  assert.match(problem, /plan a contract/);
  assert.match(problem, /delete it/);

  const reached = plant(t, { ...SHOP, "packages/shop/src/refund.test.ts": 'import { test } from "node:test";\nimport { refund } from "./refund.js";\ntest("2.1 · refunds nothing", () => refund());\n' });
  assert.deepEqual(await allocationProblems(reached, ["shop"]), []);
  const measured = plant(t, { ...SHOP, "packages/shop/survey-coverage.json": JSON.stringify({ "src/refund.ts": { 2: 1 } }) });
  assert.deepEqual(await allocationProblems(measured, ["shop"]), [], "a file a numbered test executed is allocated by the coverage map");
  const unnumbered = plant(t, { ...SHOP, "packages/shop/src/refund.test.ts": 'import { test } from "node:test";\nimport { refund } from "./refund.js";\ntest("refunds nothing", () => refund());\n' });
  assert.deepEqual(await unallocatedCode(unnumbered, ["shop"]), [{ file: "packages/shop/src/refund.ts", lines: 2 }], "a test with no number allocates nothing");
});

test("10.1 · a project that names no stories has its every package under packages/ checked", async (t: TestContext) => {
  assert.deepEqual(await unallocatedCode(plant(t, SHOP)), [{ file: "packages/shop/src/refund.ts", lines: 2 }]);
});

test("10.2 · a source file whose capability.json declaration names a capability its numbered tests do not reach fails, naming the file, the declaration, the capability.json it is declared in and the capabilities that do; reached, it passes; an opening header declares nothing, so it fails nothing", async (t: TestContext) => {
  const declaring = (title: string) => ({ ...SHOP, "packages/shop/src/capability.json": JSON.stringify({ exceptions: { "cart.ts": title } }) });
  const wrong = plant(t, declaring("2 · Refunds"));
  assert.deepEqual(await misdeclaredCode(wrong, ["shop"]), [{ file: "packages/shop/src/cart.ts", declared: 2, reachedBy: [1] }]);
  const [problem = "", ...rest] = (await allocationProblems(wrong, ["shop"])).filter((said) => said.includes("cart.ts"));
  assert.deepEqual(rest, []);
  assert.match(problem, /packages\/shop\/src\/cart\.ts declares capability 2 in packages\/shop\/src\/capability\.json/);
  assert.match(problem, /reach it: 1\b/);
  assert.doesNotMatch(problem, /opening comment/);

  const wholeFolder = plant(t, { ...SHOP, "packages/shop/src/capability.json": JSON.stringify({ capability: "2 · Refunds" }) });
  const [fromFolder = "", ...others] = (await allocationProblems(wholeFolder, ["shop"])).filter((said) => said.includes("cart.ts"));
  assert.deepEqual(others, []);
  assert.match(fromFolder, /packages\/shop\/src\/cart\.ts declares capability 2 in packages\/shop\/src\/capability\.json/);
  assert.match(fromFolder, /reach it: 1\b/);
  assert.doesNotMatch(fromFolder, /opening comment/, "a capability.json declaration points at the capability.json, not the file's opening comment");

  assert.deepEqual(await misdeclaredCode(plant(t, declaring("1 · Cart")), ["shop"]), []);
  const measured = plant(t, { ...declaring("2 · Refunds"), "packages/shop/survey-coverage.json": JSON.stringify({ "src/cart.ts": { 2: 1 } }) });
  assert.deepEqual(await misdeclaredCode(measured, ["shop"]), [], "the coverage map reaches it for capability 2");

  const headed = plant(t, { ...SHOP, "packages/shop/src/cart.ts": `/** Capability 2 · Refunds: the cart. */\n${SHOP["packages/shop/src/cart.ts"]}` });
  assert.deepEqual(await misdeclaredCode(headed, ["shop"]), [], "an opening header declares nothing, so it names no capability the tests do not reach");
  assert.deepEqual((await allocationProblems(headed, ["shop"])).filter((said) => said.includes("cart.ts")), []);
});

test("10.3 · asked to, a source file with no home, no capability.json above it, an opening header included, fails, naming the file, the capability the survey infers and the capability.json in its own folder to put it in; declared by a capability.json, it passes, and unasked nothing changes", async (t: TestContext) => {
  const reached = {
    ...SHOP,
    "packages/shop/src/refund.test.ts": 'import { test } from "node:test";\nimport { refund } from "./refund.js";\ntest("2.1 · refunds nothing", () => refund());\n',
    "packages/shop/src/refunds/partial.ts": "export const partial = 3;\n",
    "packages/shop/src/refunds/partial.test.ts": 'import { test } from "node:test";\nimport { partial } from "./partial.js";\ntest("2.2 · refunds part", () => partial);\n',
  };
  const undeclared = plant(t, reached);
  assert.deepEqual(await undeclaredCode(undeclared, ["shop"]), [{ file: "packages/shop/src/cart.ts", suggested: 1 }, { file: "packages/shop/src/refund.ts", suggested: 2 }, { file: "packages/shop/src/refunds/partial.ts", suggested: 2 }]);
  assert.deepEqual(await allocationProblems(undeclared, ["shop"]), [], "a project that has not asked keeps working without the convention");
  const said = await allocationProblems(undeclared, ["shop"], { undeclaredFails: true });
  assert.equal(said.length, 3);
  assert.match(said[0] ?? "", /packages\/shop\/src\/cart\.ts\b/);
  assert.match(said[0] ?? "", /"1 · /);
  assert.match(said[0] ?? "", /packages\/shop\/src\/capability\.json/);
  assert.match(said[1] ?? "", /packages\/shop\/src\/refund\.ts\b/);
  assert.match(said[1] ?? "", /"2 · /);
  assert.match(said[2] ?? "", /packages\/shop\/src\/refunds\/partial\.ts\b/);
  assert.match(said[2] ?? "", /"2 · /);
  assert.match(said[2] ?? "", /packages\/shop\/src\/refunds\/capability\.json/, "the capability.json named is the one in the file's own folder");

  const inJson = plant(t, {
    ...reached,
    "packages/shop/src/capability.json": JSON.stringify({ capability: "1 · Cart", exceptions: { "refund.ts": "2 · Refunds" } }),
    "packages/shop/src/refunds/capability.json": JSON.stringify({ capability: "2 · Refunds" }),
  });
  assert.deepEqual(await allocationProblems(inJson, ["shop"], { undeclaredFails: true }), [], "a capability.json above each file is its home");
  const headed = plant(t, {
    ...reached,
    "packages/shop/src/cart.ts": `#!/usr/bin/env node\n// Capability 1 · Cart\n${SHOP["packages/shop/src/cart.ts"]}`,
    "packages/shop/src/refund.ts": `/** Capability 2 · Refunds */\n${SHOP["packages/shop/src/refund.ts"]}`,
    "packages/shop/src/refunds/partial.ts": `/** Capability 2 · Refunds */\n${reached["packages/shop/src/refunds/partial.ts"]}`,
  });
  assert.deepEqual((await undeclaredCode(headed, ["shop"])).map(({ file, suggested }) => [file, suggested]), [["packages/shop/src/cart.ts", 1], ["packages/shop/src/refund.ts", 2], ["packages/shop/src/refunds/partial.ts", 2]], "an opening header is no home");
  const headedSaid = await allocationProblems(headed, ["shop"], { undeclaredFails: true });
  assert.equal(headedSaid.length, 3);
  assert.match(headedSaid[0] ?? "", /packages\/shop\/src\/cart\.ts\b/);
  assert.match(headedSaid[0] ?? "", /packages\/shop\/src\/capability\.json/);
  assert.deepEqual(await allocationProblems(headed, ["shop"]), [], "unasked, a header-only file still passes");
  const unreached = plant(t, { ...SHOP, "packages/shop/src/capability.json": JSON.stringify({ exceptions: { "cart.ts": "1 · Cart" } }) });
  const [only = "", ...rest] = await allocationProblems(unreached, ["shop"], { undeclaredFails: true });
  assert.deepEqual(rest, [], "a file nothing reaches is named once, as unallocated");
  assert.match(only, /refund\.ts \(2 lines\) belongs to no capability/);
});

test("10.4 · a refused file whose package's coverage map has no entry for it is also told to re-measure that map with pnpm survey:coverage <package>; a package with no map, or a map holding the file, is not", async (t: TestContext) => {
  const stale = plant(t, { ...SHOP, "packages/shop/survey-coverage.json": JSON.stringify({ "src/cart.ts": { 1: 1 } }) });
  const [unreached = "", ...rest] = await allocationProblems(stale, ["shop"]);
  assert.deepEqual(rest, []);
  assert.match(unreached, /refund\.ts \(2 lines\) belongs to no capability/);
  assert.match(unreached, /pnpm survey:coverage shop/);
  const [unmapped = ""] = await allocationProblems(plant(t, SHOP), ["shop"]);
  assert.doesNotMatch(unmapped, /survey:coverage/, "a package with no coverage map is not told to re-measure one");

  const declaring = { ...SHOP, "packages/shop/src/capability.json": JSON.stringify({ exceptions: { "cart.ts": "2 · Refunds" } }) };
  const misdeclared = (map: Record<string, unknown>) => async () =>
    (await allocationProblems(plant(t, { ...declaring, "packages/shop/survey-coverage.json": JSON.stringify(map) }), ["shop"])).find((said) => said.includes("cart.ts declares capability 2")) ?? "";
  assert.match(await misdeclared({ "src/other.ts": { 2: 1 } })(), /pnpm survey:coverage shop/);
  assert.doesNotMatch(await misdeclared({ "src/cart.ts": { 1: 1 } })(), /survey:coverage/, "a map holding the file has been measured since it was written");
});

test("10.5 · a refused file told to re-measure its package's coverage map is also told that a file only a browser proof reaches enters that map once the proof records its coverage with recordBrowserCoverage", async (t: TestContext) => {
  const [told = ""] = await allocationProblems(plant(t, { ...SHOP, "packages/shop/survey-coverage.json": JSON.stringify({ "src/cart.ts": { 1: 1 } }) }), ["shop"]);
  assert.match(told, /pnpm survey:coverage shop/);
  assert.match(told, /only a browser proof reaches/);
  assert.match(told, /recordBrowserCoverage/);
  const [unmapped = ""] = await allocationProblems(plant(t, SHOP), ["shop"]);
  assert.doesNotMatch(unmapped, /recordBrowserCoverage/, "a refusal not told to re-measure is not told how a browser proof enters the map");
});

const REFUNDS = {
  "packages/shop/package.json": JSON.stringify({ name: "@x/shop" }),
  "packages/shop/src/cart.ts": SHOP["packages/shop/src/cart.ts"],
  "packages/shop/src/cart.test.ts": SHOP["packages/shop/src/cart.test.ts"],
  "packages/shop/src/refunds/refund.ts": "export const refund = () => 0;\n",
  "packages/shop/src/refunds/refund.test.ts": 'import { test } from "node:test";\nimport { refund } from "./refund.js";\ntest("2.1 · refunds nothing", () => refund());\n',
};

test("10.6 · a source file listed as an exception in two capability.json files, or listed in one and inherited from a nearer one, fails once, naming the file and both capability.json files, without being asked; one home passes", async (t: TestContext) => {
  const top = "packages/shop/src/capability.json";
  const near = "packages/shop/src/refunds/capability.json";
  const listedAbove = JSON.stringify({ capability: "1 · Cart", exceptions: { "refunds/refund.ts": "2 · Refunds" } });
  for (const [nearer, why] of [
    [{ exceptions: { "refund.ts": "2 · Refunds" } }, "listed as an exception in both"],
    [{ capability: "2 · Refunds" }, "listed above and inherited from the nearer one"],
  ] as const) {
    const said = await allocationProblems(plant(t, { ...REFUNDS, [top]: listedAbove, [near]: JSON.stringify(nearer) }), ["shop"]);
    assert.equal(said.length, 1, why);
    assert.match(said[0] ?? "", /packages\/shop\/src\/refunds\/refund\.ts\b/, why);
    assert.ok(said[0]?.includes(top), why);
    assert.ok(said[0]?.includes(near), why);
  }
  assert.deepEqual(await allocationProblems(plant(t, { ...REFUNDS, [top]: listedAbove }), ["shop"]), [], "listed once, with no nearer capability.json, it has one home");
  assert.deepEqual(await allocationProblems(plant(t, { ...REFUNDS, [top]: JSON.stringify({ capability: "1 · Cart" }), [near]: JSON.stringify({ capability: "2 · Refunds" }) }), ["shop"]), [], "a nearer capability.json's capability alone is its one home");
});

test("10.7 · An exception naming a path that is not a non-test file inside its capability.json's own folder fails, naming the capability.json and the key; one naming a file there that is not code, a shell script or SQL file, passes", async (t: TestContext) => {
  const json = "packages/shop/src/cart/capability.json";
  const stale = ["gone.ts", "../refund.ts", "cart.test.ts", "missing.sh"];
  const said = await allocationProblems(plant(t, {
    "packages/shop/package.json": JSON.stringify({ name: "@x/shop" }),
    "packages/shop/src/cart/cart.ts": SHOP["packages/shop/src/cart.ts"],
    "packages/shop/src/cart/cart.test.ts": SHOP["packages/shop/src/cart.test.ts"],
    "packages/shop/src/cart/deploy.sh": "#!/bin/sh\necho deploy\n",
    "packages/shop/src/cart/schema.sql": "select 1;\n",
    "packages/shop/src/cart/notes.md": "notes\n",
    "packages/shop/src/cart/extra.ts": "export const extra = 1;\n",
    "packages/shop/src/cart/extra.test.ts": 'import { test } from "node:test";\nimport { extra } from "./extra.js";\ntest("2.2 · extra", () => extra);\n',
    "packages/shop/src/refund.ts": "export const refund = () => 0;\n",
    "packages/shop/src/refund.test.ts": 'import { test } from "node:test";\nimport { refund } from "./refund.js";\ntest("2.1 · refunds nothing", () => refund());\n',
    [json]: JSON.stringify({ capability: "1 · Cart", exceptions: { "extra.ts": "2 · Refunds", "deploy.sh": "2 · Refunds", "schema.sql": "1 · Cart", "notes.md": "1 · Cart", ...Object.fromEntries(stale.map((key) => [key, "1 · Cart"])) } }),
  }), ["shop"]);
  assert.equal(said.length, stale.length, said.join("\n"));
  for (const key of stale) assert.equal(said.filter((problem) => problem.includes(json) && problem.includes(key)).length, 1, key);
});

const DESKTOP = {
  "packages/app/package.json": JSON.stringify({ name: "@x/app" }),
  "packages/app/src/main.ts": "export const main = 1;\n",
  "packages/app/src/main.test.ts": 'import { test } from "node:test";\nimport { main } from "./main.js";\ntest("1.1 · mounts", () => main);\n',
  "apps/desktop/package.json": JSON.stringify({ name: "@x/desktop" }),
  "apps/desktop/src/capture/shot.ts": "export const shot = () => 0;\n",
  "apps/desktop/src/capture/shot.test.ts": 'import { test } from "node:test";\nimport { shot } from "./shot.js";\ntest("2.1 · shoots", () => shot());\n',
};

test("10.6 · a desktop file of the app story listed as an exception in two apps/desktop capability.json files, or listed in one and inherited from a nearer one, fails once, naming the file and both capability.json files", async (t: TestContext) => {
  const top = "apps/desktop/src/capability.json";
  const near = "apps/desktop/src/capture/capability.json";
  const listedAbove = JSON.stringify({ capability: "1 · Lifecycle", exceptions: { "capture/shot.ts": "2 · Capture" } });
  for (const [nearer, why] of [
    [{ exceptions: { "shot.ts": "2 · Capture" } }, "listed as an exception in both"],
    [{ capability: "2 · Capture" }, "listed above and inherited from the nearer one"],
  ] as const) {
    const said = await allocationProblems(plant(t, { ...DESKTOP, [top]: listedAbove, [near]: JSON.stringify(nearer) }), ["app"]);
    assert.equal(said.length, 1, `${why}: ${said.join("\n")}`);
    assert.match(said[0] ?? "", /apps\/desktop\/src\/capture\/shot\.ts\b/, why);
    assert.ok(said[0]?.includes(top), why);
    assert.ok(said[0]?.includes(near), why);
  }
  assert.deepEqual(await allocationProblems(plant(t, { ...DESKTOP, [top]: listedAbove }), ["app"]), [], "listed once, with no nearer capability.json, it has one home");
});

test("10.7 · An exception in an apps/desktop capability.json of the app story naming a path that is not a non-test file inside its folder fails, naming the capability.json and the key; one naming a file there passes", async (t: TestContext) => {
  const json = "apps/desktop/src/capture/capability.json";
  const stale = ["gone.ts", "../main.ts", "shot.test.ts", "missing.sh"];
  const said = await allocationProblems(plant(t, {
    ...DESKTOP,
    "apps/desktop/src/capture/deploy.sh": "#!/bin/sh\necho deploy\n",
    [json]: JSON.stringify({ capability: "2 · Capture", exceptions: { "deploy.sh": "2 · Capture", ...Object.fromEntries(stale.map((key) => [key, "2 · Capture"])) } }),
  }), ["app"]);
  assert.equal(said.length, stale.length, said.join("\n"));
  for (const key of stale) assert.equal(said.filter((problem) => problem.includes(json) && problem.includes(key)).length, 1, key);
});
