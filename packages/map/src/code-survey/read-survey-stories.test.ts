import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { AnnotatedTree } from "@storytree/library";

import { codeSurveyReader, drawsItself, storyTests, testedNumbers, untestedContracts } from "./read-survey.js";

const tree = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }] }] } as unknown as AnnotatedTree;

test("8.44 reading an imported story's tests finds its numbered titles where it was imported from: the checkout itself when that is the import (by its top or its origin), else the folder this machine imports it from; an imported story whose import is neither is unseen", async () => {
  const repo = await mkdtemp(path.join(tmpdir(), "code-survey-mapped-tests-"));
  const elsewhere = await mkdtemp(path.join(tmpdir(), "code-survey-mapped-elsewhere-"));
  const from = "https://github.com/shop/shop.git";
  const contracts = [{ title: "1.1 · adds" }, { title: "1.2 · empties" }];
  const planFrom = (key: string) => ({ arcs: [], stories: [
    { id: "story-cart", title: "@shop/cart", mapped: { from: key, package: "packages/cart", folders: ["packages/cart"] }, capabilities: [{ id: "cap-cart", title: "1 · Adding", contracts }] },
  ] } as unknown as AnnotatedTree);
  try {
    await mkdir(path.join(repo, "packages/cart/src"), { recursive: true });
    await mkdir(path.join(repo, "packages/pay"), { recursive: true });
    await writeFile(path.join(repo, "packages/cart/src/cart.js"), "export const add = 1;\n");
    await writeFile(path.join(repo, "packages/cart/src/cart.test.js"), 'import { add } from "./cart.js";\ntest("1.1 adds", () => add);\n');
    await writeFile(path.join(repo, "packages/pay/pay.test.js"), 'test("1.2 pays, another package\'s", () => 1);\n');
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "shop");
    git("remote", "add", "origin", from);
    const top = realpathSync(repo);

    assert.deepEqual(await storyTests(path.join(repo, "packages"), planFrom(from), "cap-cart"), { numbers: ["1.1"], seen: true }, "the checkout whose origin is the import");
    assert.deepEqual(await storyTests(repo, planFrom(top), "cap-cart"), { numbers: ["1.1"], seen: true }, "the checkout whose top is the import");
    assert.deepEqual(await storyTests(elsewhere, planFrom(from), "cap-cart", { imports: [{ folder: top, repository: from }] }), { numbers: ["1.1"], seen: true }, "the folder this machine imports it from");
    assert.deepEqual(await storyTests(elsewhere, planFrom(from), "cap-cart"), { numbers: [], seen: false }, "an import neither the checkout nor this machine's");
    assert.deepEqual(await storyTests(elsewhere, planFrom(top), "cap-cart", { imports: [{ folder: top }] }), { numbers: ["1.1"], seen: true }, "an import keyed by its folder");
    git("remote", "rename", "origin", "upstream");
    assert.deepEqual(await storyTests(repo, planFrom(from), "cap-cart"), { numbers: ["1.1"], seen: true }, "a checkout whose only remote is not named origin");
    assert.deepEqual(untestedContracts(planFrom(from), "cap-cart", (await storyTests(repo, planFrom(from), "cap-cart")).numbers), ["1.2 · empties"]);
  } finally {
    await removeTemp(repo);
    await removeTemp(elsewhere);
  }
});

test("8.32 a numbered test carries its contract's number whatever its test file's script extension, so the untested list never names it", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-extensions-"));
  const contracts = ["1.1 · ts", "1.2 · mjs", "1.3 · cjs", "1.4 · mts", "1.5 · none"].map((title) => ({ title }));
  const plan = { arcs: [], stories: [{ id: "story-lanes", title: "Lanes", capabilities: [{ id: "cap-run", title: "1 · Run", contracts }] }] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/lanes/src"), { recursive: true });
    await writeFile(path.join(folder, "packages/lanes/src/run.mjs"), "export const run = 1;\n");
    for (const [extension, number] of [["ts", "1.1"], ["mjs", "1.2"], ["cjs", "1.3"], ["mts", "1.4"]]) {
      await writeFile(path.join(folder, `packages/lanes/src/run.test.${extension}`), `import { run } from "./run.mjs";\ntest("${number} · runs", () => run);\n`);
    }
    const tested = await testedNumbers(folder, plan, "cap-run");
    assert.deepEqual([...tested].sort(), ["1.1", "1.2", "1.3", "1.4"]);
    assert.deepEqual(untestedContracts(plan, "cap-run", tested), ["1.5 · none"]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.60 the untested list never names a contract whose proved_by tests storytree verified, passing or failing; one they never ran is still named", () => {
  const verified = (state: string) => ({ reported: { state: "not-checked" }, verified: { state } });
  const contracts = [
    { title: "3.1 · totals", provedBy: ["tests/test_total.py::test_total"], health: verified("passing") },
    { title: "3.2 · rounds", provedBy: ["tests/test_total.py::test_round"], health: verified("failing") },
    { title: "3.3 · never run", provedBy: ["tests/test_total.py::test_never"], health: verified("not-checked") },
    { title: "3.4 · no link", health: verified("passing") },
  ];
  const plan = { arcs: [], stories: [{ id: "story-total", title: "Total", capabilities: [{ id: "cap-total", title: "3 · Total", contracts }] }] } as unknown as AnnotatedTree;
  assert.deepEqual(untestedContracts(plan, "cap-total", []), ["3.3 · never run", "3.4 · no link"]);
});

test("8.40 reading a capability's story tests says whether its story's package was seen in the checkout: a story with no package there, and no pytest numbers, is unseen; testedNumbers still reads the numbers alone", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-seen-"));
  const contracts = [{ title: "1.1 · adds" }];
  const plan = { arcs: [], stories: [
    { id: "story-cart", title: "Cart", capabilities: [{ id: "cap-cart", title: "1 · Adding", contracts }] },
    { id: "story-ghost", title: "Ghost", capabilities: [{ id: "cap-ghost", title: "1 · Haunting", contracts }] },
  ] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/cart/src"), { recursive: true });
    await writeFile(path.join(folder, "packages/cart/src/cart.ts"), "export const add = 1;\n");
    await writeFile(path.join(folder, "packages/cart/src/cart.test.ts"), 'import { add } from "./cart.js";\ntest("1.1 adds", () => add);\n');
    assert.deepEqual(await storyTests(folder, plan, "cap-cart"), { numbers: ["1.1"], seen: true });
    assert.deepEqual(await storyTests(folder, plan, "cap-ghost"), { numbers: [], seen: false }, "a story with no package in the checkout is unseen");
    assert.deepEqual(await testedNumbers(folder, plan, "cap-cart"), ["1.1"]);
    await writeFile(path.join(folder, "test_ghost.py"), "def test_1_1_haunts():\n    pass\n");
    assert.deepEqual(await storyTests(folder, { ...plan, stories: [plan.stories[1]!] } as AnnotatedTree, "cap-ghost"), { numbers: ["1.1"], seen: true }, "pytest numbers are seen tests");
  } finally {
    await removeTemp(folder);
  }
});

test("8.65 storytree draws an imported story itself exactly when its import is on this machine and the survey reads its code into at least one capability: code in a language it cannot read, or an import found nowhere here, is the agent's to draw", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "draws-itself-"));
  try {
    const shop = path.join(root, "shop");
    const tool = path.join(root, "tool");
    await mkdir(path.join(shop, "src", "cart"), { recursive: true });
    await writeFile(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    await writeFile(path.join(shop, "src", "cart", "index.js"), "export const cart = 1;\n");
    await mkdir(path.join(tool, "cmd"), { recursive: true });
    await writeFile(path.join(tool, "package.json"), JSON.stringify({ name: "tool" }));
    await writeFile(path.join(tool, "cmd", "main.go"), "package main\n\nfunc main() {}\n");
    const story = (from: string) => ({ mapped: { from, package: ".", folders: ["."] } }) as never;
    const here = (from: string) => [{ project: "p", machine: "m", machineName: "m", folder: from }] as never;
    assert.equal(await drawsItself(root, story(shop), [], here(shop)), true, "readable code, imported here");
    assert.equal(await drawsItself(root, story(tool), [], here(tool)), false, "only Go, which the survey does not read");
    assert.equal(await drawsItself(root, story(path.join(root, "elsewhere")), [], here(shop)), false, "its import is not on this machine");
  } finally {
    await removeTemp(root);
  }
});

test("8.67 a story's survey read from disk carries its capabilities' nested parts and the imports reaching round a part's entry", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-parts-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src", "cart", "items"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop" }));
    await writeFile(path.join(root, "src/index.ts"), 'export { add } from "./cart/index.js";\nexport { item } from "./cart/items/item.js";\n');
    await writeFile(path.join(root, "src/cart/index.ts"), 'export const add = () => 1;\n');
    await writeFile(path.join(root, "src/cart/items/index.ts"), 'export { item } from "./item.js";\n');
    await writeFile(path.join(root, "src/cart/items/item.ts"), "export const item = 2;\n");
    await writeFile(path.join(root, "src/index.test.ts"), 'import { add, item } from "./index.js";\ntest("3.1 a claim holds", () => add() + item);\n');
    const parts = (await codeSurveyReader().read(folder, tree))["story-shop"]?.parts;
    assert.deepEqual(parts?.capabilities["cap-claims"]?.map((part) => [part.folder, part.parts.map((inner) => inner.folder)]), [["src/cart", ["src/cart/items"]]]);
    assert.deepEqual(parts?.clashes.map(({ from, to, around }) => [from, to, around]), [["src/index.ts", "src/cart/items/item.ts", ["src/cart", "src/cart/items"]]]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.72 a folder whose only addition is a capability.json is no part: read from disk, the capability.json declares its files, package-relative in declaredIn, and the survey's nested parts and clashes are those of the same code without it", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-json-parts-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src", "cart", "helpers"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop" }));
    await writeFile(path.join(root, "src/index.ts"), 'export { add } from "./cart/index.js";\nexport { round } from "./cart/helpers/round.js";\n');
    await writeFile(path.join(root, "src/cart/index.ts"), 'export const add = () => 1;\n');
    await writeFile(path.join(root, "src/cart/helpers/round.ts"), "export const round = 2;\n");
    await writeFile(path.join(root, "src/index.test.ts"), 'import { add, round } from "./index.js";\ntest("3.1 a claim holds", () => add() + round);\n');
    const without = (await codeSurveyReader().read(folder, tree))["story-shop"];
    await writeFile(path.join(root, "src/cart/helpers/capability.json"), JSON.stringify({ capability: "3 · Claims" }));
    const withJson = (await codeSurveyReader().read(folder, tree))["story-shop"];
    assert.deepEqual(without?.parts?.capabilities["cap-claims"]?.map((part) => [part.folder, part.files, part.parts.map((inner) => inner.folder)]), [["src/cart", ["src/cart/helpers/round.ts", "src/cart/index.ts"], []]]);
    assert.deepEqual(withJson?.parts, without?.parts);
    assert.deepEqual(withJson?.files.find((file) => file.path === "src/cart/helpers/round.ts"),
      { path: "src/cart/helpers/round.ts", lines: 1, capability: "cap-claims", declared: 3, declaredIn: "src/cart/helpers/capability.json", reachedBy: [3] });
  } finally {
    await removeTemp(folder);
  }
});

test("8.74 a file moved under a new capability.json reads under the new capability when the story's survey-coverage.json still holds only the old path", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-moved-"));
  const moved = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-fold", title: "23 · Fold" }] }] } as unknown as AnnotatedTree;
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src", "fold"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop" }));
    await writeFile(path.join(root, "src/fold/readings.ts"), "export const readings = 1;\n");
    await writeFile(path.join(root, "src/fold/capability.json"), JSON.stringify({ capability: "23 · Fold" }));
    await writeFile(path.join(root, "src/readings.test.ts"), 'import { readings } from "./fold/readings.js";\ntest("3.1 a claim holds", () => readings);\n');
    await writeFile(path.join(root, "survey-coverage.json"), JSON.stringify({ "src/readings.ts": { "3": 2 } }));
    assert.deepEqual((await codeSurveyReader().read(folder, moved))["story-shop"]?.files.find((file) => file.path === "src/fold/readings.ts"),
      { path: "src/fold/readings.ts", lines: 1, capability: "cap-fold", declared: 23, declaredIn: "src/fold/capability.json", reachedBy: [3] });
  } finally {
    await removeTemp(folder);
  }
});
