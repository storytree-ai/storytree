// Capability 8 · Code survey
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { appendFile, chmod, copyFile, mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { quietFor, removeTemp, waitUntil } from "@storytree/test-waits";

import type { AnnotatedTree, StorySurvey } from "@storytree/library";

import { capabilitiesOfFiles, codeSurveyReader, drawsItself, placeFiles, noMergedMain, offThreadSurveyReader, readCodeSurvey, storyTests, surveyCodeName, testedNumbers, untestedContracts } from "./read-survey.js";
import { focusProject } from "../read.js";
import { importedSource } from "./survey-source.js";
import "./survey-worker.js";

const tree = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }] }] } as unknown as AnnotatedTree;

test("8.1, 8.5 Constructor stories survey alongside ordinary stories and storytree's package aliases, which a user's story of the same title does not take, and a factory plugin's story is surveyed from its plugin's package whatever its title", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-titles-"));
  const fixtures = [["story-shop", "Shop", "shop"], ["story_f9fb5136c28f", "The command line", "cli"],
    ["story_6def59292b78", "Context", "project-and-caller"],
    ["story_73dad81ba7a7", "Code map", "map"], ["story_deee4230348c", "Map view", "forest"], ["story_d754d997f22a", "Knowledge graph", "knowledge-core"],
    ["story_7722ddb5461e", "Work board", "arc-surface"], ["story_a93c6fb1a257", "Desktop app", "app"], ["story_b91056a06337", "Setup", "app-setup"],
    ["story-user-setup", "Setup", "setup"], ["story-user-context", "Context", "context"], ["story-user-command-line", "The command line", "command-line"],
    ["story-voice", "Talk to storytree by voice", "voice"],
    ["story-website", "Website", "website"], ["story-constructor", "Constructor", "constructor"]] as const;
  const stories = fixtures.map(([id, title, name]) => ({ id, title, ...(id === "story-voice" ? { plugin: "voice" } : {}), capabilities: [{ id: `cap-${name}`, title: "1 · Value" }] }));
  const ordinary = { arcs: [], stories: stories.slice(0, -1) } as unknown as AnnotatedTree;
  const reader = codeSurveyReader();
  try {
    for (const [, , name] of fixtures) {
      const src = path.join(folder, "packages", name, "src");
      await mkdir(src, { recursive: true });
      await writeFile(path.join(src, "value.ts"), "export const value = 1;\n");
      await writeFile(path.join(src, "value.test.ts"), 'import { value } from "./value.js";\ntest("1.1 a value", () => value);\n');
    }
    const before = await reader.read(folder, ordinary);
    for (const title of ["Constructor", "The Constructor"]) {
      const plan = { arcs: [], stories: stories.map(story => story.id === "story-constructor" ? { ...story, title } : story) } as unknown as AnnotatedTree;
      const survey = await reader.read(folder, plan);
      assert.deepEqual(Object.keys(survey).sort(), stories.map(story => story.id).sort());
      for (const [id, , name] of fixtures) {
        assert.deepEqual(survey[id]?.files, [{ path: "src/value.ts", lines: 1, capability: `cap-${name}` }]);
      }
    }
    await writeFile(path.join(folder, "packages/shop/src/value.ts"), "export const value = 1;\nexport const another = 2;\n");
    const after = await reader.read(folder, ordinary);
    assert.equal(after["story-shop"]?.files[0]?.lines, 2);
    assert.equal(after["story-constructor"], undefined);
    assert.equal(after["story_f9fb5136c28f"], before["story_f9fb5136c28f"]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.10 disk, fetched-main and focus surveys skip oversized titles and retain unrelated proof", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-bounds-"));
  const plan = { ...tree, stories: [{ ...tree.stories[0], capabilities: [{ ...tree.stories[0]!.capabilities[0], dependsOn: [],
    contracts: [{ id: "claim-proof", title: "3.1 a claim holds" }],
  }] }] } as unknown as AnnotatedTree;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true });
  try {
    for (const mode of ["disk", "git"]) {
      const checkout = path.join(folder, mode);
      const src = path.join(checkout, "packages/shop/src");
      await mkdir(src, { recursive: true });
      await writeFile(path.join(src, "claim.ts"), "export const claim = 1;");
      await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1–3.2 ordinary proof", () => claim);');
      await writeFile(path.join(src, "oversized.test.ts"), [
        'throw new Error("source must never execute");',
        'test("3.1–3.9007199254740991 oversized", () => {});',
        'const TITLE = "shop 3.1–3.128, 3.129–3.257 cumulative";',
        'test(TITLE, () => {});',
        'test(`${TITLE} template`, () => {});',
        'test("3.3 valid after refusal", () => {});',
      ].join("\n"));
      if (mode === "git") {
        git(checkout, "init", "-b", "main");
        git(checkout, "add", ".");
        git(checkout, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
        const origin = path.join(folder, "origin.git");
        git(folder, "init", "--bare", origin);
        git(checkout, "remote", "add", "origin", origin);
        git(checkout, "push", "origin", "main");
      }
      const survey = (await readCodeSurvey(checkout, plan))["story-shop"]!;
      assert.deepEqual(survey.files, [{ path: "src/claim.ts", lines: 1, capability: "cap-claims" }]);
      assert.deepEqual(survey.tests?.find(file => file.path === "src/claim.test.ts")?.titles.map(title => title.number), ["3.1", "3.2"]);
      assert.deepEqual(survey.tests?.find(file => file.path === "src/oversized.test.ts")?.titles, [{ number: "3.3", title: "3.3 valid after refusal" }]);
      const focus = await focusProject({ projectTree: async () => plan }, checkout, { select: "promise:claim-proof", down: 1, mode: "show" });
      assert.equal(focus.refused, false);
      assert.ok(focus.rows?.some(row => row.id === "test:packages/shop/src/claim.test.ts"));
      assert.equal(focus.rows?.some(row => row.id === "test:packages/shop/src/oversized.test.ts"), false);
    }
  } finally {
    await removeTemp(folder);
  }
});

test("8.1 a numbered test reaches its own package's public subpath through package.json exports", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-self-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }));
    await writeFile(path.join(root, "src/claim.ts"), "export const claim = () => 1;\n");
    await writeFile(path.join(root, "src/claim.test.ts"), 'import { claim } from "@x/shop/claim";\ntest("3.1 a claim holds", () => claim());\n');
    const survey = await codeSurveyReader().read(folder, tree);
    assert.deepEqual(survey["story-shop"]?.files, [{ path: "src/claim.ts", lines: 1, capability: "cap-claims" }]);
    assert.deepEqual(survey["story-shop"]?.tests?.[0]?.imports, [{ from: "src/claim.test.ts", to: "src/claim.ts" }]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.13 a numbered test outside src reaches source through its helpers without reading unrelated scripts", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-tests-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    await mkdir(path.join(root, "test"), { recursive: true });
    await writeFile(path.join(root, "src/claim.js"), "export const claim = () => 1;\n");
    await writeFile(path.join(root, "test/fake-dom.ts"), 'export { claim } from "../src/claim.js";\n');
    await writeFile(path.join(root, "test/claim.test.js"), 'import { claim } from "./fake-dom.js";\ntest("3.1 a claim holds", () => claim());\n');
    await writeFile(path.join(root, "release.js"), 'throw new Error("unrelated script");\n');
    const read: string[] = [];
    const survey = await codeSurveyReader({ readFile: file => (read.push(file), readFile(file, "utf8")) }).read(folder, tree);
    assert.deepEqual(survey["story-shop"]?.files, [{ path: "src/claim.js", lines: 1, capability: "cap-claims" }]);
    assert.deepEqual(survey["story-shop"]?.tests?.map(file => file.path), ["test/claim.test.js", "test/fake-dom.ts"]);
    assert.equal(read.includes(path.join(root, "release.js")), false);
  } finally {
    await removeTemp(folder);
  }
});

test("8.13 8.5 CommonJS helper chains stay within the package and refresh when a helper changes or disappears", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-helpers-"));
  try {
    const root = path.join(folder, "packages/shop");
    for (const dir of ["src", "test", "helpers", "node_modules/hidden", "../other"]) {
      await mkdir(path.join(root, dir), { recursive: true });
    }
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop", exports: { "./helper": "./helpers/index.js" } }));
    await writeFile(path.join(root, "src/claim.js"), "module.exports = () => 1;\n");
    await writeFile(path.join(root, "test/claim.test.cjs"), 'const claim = require("./page-helpers.cjs");\ntest("3.1 a claim holds", () => claim());\n');
    await writeFile(path.join(root, "test/page-helpers.cjs"), 'module.exports = require("@x/shop/helper");\nrequire("../../other/helper.js");\nrequire("../node_modules/hidden/index.js");\n');
    const helper = path.join(root, "helpers/index.js");
    await writeFile(helper, 'require("../test/page-helpers.cjs");\nmodule.exports = require("../src/claim.js");\n');
    await writeFile(path.join(root, "../other/helper.js"), 'require("../shop/src/claim.js");\n');
    await writeFile(path.join(root, "node_modules/hidden/index.js"), 'require("../../src/claim.js");\n');
    const read: string[] = [];
    const reader = codeSurveyReader({ readFile: file => (read.push(file), readFile(file, "utf8")) });
    const first = await reader.read(folder, tree);
    assert.deepEqual(first["story-shop"]?.files, [{ path: "src/claim.js", lines: 1, capability: "cap-claims" }]);
    assert.deepEqual(first["story-shop"]?.tests?.map(file => file.path), ["test/claim.test.cjs", "test/page-helpers.cjs", "helpers/index.js"]);
    assert.equal(read.some(file => file.includes(`${path.sep}other${path.sep}`) || file.includes(`${path.sep}node_modules${path.sep}`)), false);
    read.length = 0;
    assert.equal((await reader.read(folder, tree))["story-shop"], first["story-shop"]);
    assert.deepEqual(read, []);
    await writeFile(helper, "module.exports = () => 2;\n");
    const changed = await reader.read(folder, tree);
    assert.deepEqual(read, [helper]);
    assert.deepEqual(changed["story-shop"]?.files, [{ path: "src/claim.js", lines: 1 }]);
    await rm(helper);
    const removed = await reader.read(folder, tree);
    assert.deepEqual(removed["story-shop"]?.tests?.map(file => file.path), ["test/claim.test.cjs", "test/page-helpers.cjs"]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.5 changes to a package's exports refresh self reach without rereading its source", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-self-cache-"));
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    const manifest = path.join(root, "package.json");
    await writeFile(path.join(root, "src/claim.ts"), "export const claim = () => 1;\n");
    await writeFile(path.join(root, "src/claim.test.ts"), 'import { claim } from "@x/shop/claim";\ntest("3.1 a claim holds", () => claim());\n');
    const read: string[] = [];
    const reader = codeSurveyReader({ readFile: file => (read.push(file), readFile(file, "utf8")) });
    await reader.read(folder, tree);
    for (const [text, reached] of [
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }), true],
      [JSON.stringify({ name: "@x/shop-other", exports: { "./claim": "./src/claim.ts" } }), false],
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }), true],
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./../shop/src/claim.ts" } }), false],
      [JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }), true],
      ['{"name":', false],
    ] as const) {
      await writeFile(manifest, text);
      read.length = 0;
      const survey = await reader.read(folder, tree);
      assert.deepEqual(read, [manifest]);
      assert.equal(survey["story-shop"]?.files[0]?.capability, reached ? "cap-claims" : undefined, text);
      read.length = 0;
      assert.equal((await reader.read(folder, tree))["story-shop"], survey["story-shop"]);
      assert.deepEqual(read, []);
    }
  } finally {
    await removeTemp(folder);
  }
});

test("8.5 a second survey with no file changed reads no file again, and a changed file is read again", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-"));
  try {
    const src = path.join(folder, "packages", "shop", "src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "claim.ts"), "export const claim = () => 1;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim holds", () => claim());\n');
    const read: string[] = [];
    const survey = codeSurveyReader({ readFile: (file) => (read.push(file), readFile(file, "utf8")) });

    const first = await survey.read(folder, tree);
    assert.equal(read.length, 2);
    read.length = 0;

    const second = await survey.read(folder, tree);
    assert.deepEqual(read, []);
    assert.equal(second["story-shop"], first["story-shop"]);

    await writeFile(path.join(src, "claim.ts"), "export const claim = () => 1;\n\nexport const twice = () => 2;\n");
    const third = await survey.read(folder, tree);
    assert.deepEqual(read, [path.join(src, "claim.ts")]);
    assert.equal(third["story-shop"]?.files.find((file) => file.path === "src/claim.ts")?.lines, 2);
  } finally {
    await removeTemp(folder);
  }
});

test("8.8 each surveyed story names the stories whose packages its package depends on, through any dependency field", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-"));
  const stories = { arcs: [], stories: ["Shop", "Till", "Bank"].map((title) => ({ id: `story-${title.toLowerCase()}`, title, capabilities: [] })) } as unknown as AnnotatedTree;
  try {
    const manifests = {
      shop: { name: "@x/shop", dependencies: { "@x/till": "workspace:*", lodash: "4" }, devDependencies: { "@x/bank": "workspace:*" } },
      till: { name: "@x/till", peerDependencies: { "@x/bank": "workspace:*" } },
      bank: { name: "@x/bank" },
    };
    for (const [name, manifest] of Object.entries(manifests)) {
      await mkdir(path.join(folder, "packages", name, "src"), { recursive: true });
      await writeFile(path.join(folder, "packages", name, "package.json"), JSON.stringify(manifest));
      await writeFile(path.join(folder, "packages", name, "src", "index.ts"), "export const it = 1;\n");
    }
    const survey = await codeSurveyReader().read(folder, stories);
    assert.deepEqual(survey["story-shop"]?.dependsOn, ["story-till", "story-bank"]);
    assert.deepEqual(survey["story-till"]?.dependsOn, ["story-bank"]);
    assert.deepEqual(survey["story-bank"]?.dependsOn, []);
  } finally {
    await removeTemp(folder);
  }
});

test("8.8 the app unions its package and desktop dependencies and refreshes only changed manifests", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-desktop-deps-"));
  const stories = { arcs: [], stories: ["App", "Till", "Bank", "Shop", "Cloud"].map((title) => ({ id: `story-${title.toLowerCase()}`, title, capabilities: [] })) } as unknown as AnnotatedTree;
  try {
    const manifests = {
      app: { name: "@x/app", dependencies: { "@x/till": "workspace:*" } },
      till: { name: "@x/till" },
      bank: { name: "@x/bank", dependencies: { "@x/desktop": "workspace:*" } },
      shop: { name: "@x/shop" },
      cloud: { name: "@x/cloud" },
    };
    for (const [name, manifest] of Object.entries(manifests)) {
      await mkdir(path.join(folder, "packages", name, "src"), { recursive: true });
      await writeFile(path.join(folder, "packages", name, "package.json"), JSON.stringify(manifest));
      await writeFile(path.join(folder, "packages", name, "src", "index.ts"), "export const value = 1;\n");
    }
    await mkdir(path.join(folder, "apps/desktop"), { recursive: true });
    const desktopManifest = path.join(folder, "apps/desktop/package.json");
    await writeFile(desktopManifest, JSON.stringify({ name: "@x/desktop", dependencies: { "@x/bank": "workspace:*" }, devDependencies: { "@x/till": "workspace:*" }, optionalDependencies: { "@x/shop": "workspace:*" }, peerDependencies: { "@x/cloud": "workspace:*", "@x/app": "workspace:*" } }));
    const read: string[] = [];
    const reader = codeSurveyReader({ readFile: (file) => (read.push(file), readFile(file, "utf8")) });
    const first = await reader.read(folder, stories);
    assert.deepEqual(first["story-app"]?.dependsOn, ["story-till", "story-bank", "story-shop", "story-cloud"]);
    assert.deepEqual(first["story-bank"]?.dependsOn, ["story-app"], "both package names identify the app story");
    read.length = 0;
    const second = await reader.read(folder, stories);
    assert.deepEqual(read, []);
    assert.equal(second["story-app"], first["story-app"]);
    await writeFile(desktopManifest, JSON.stringify({ name: "@x/desktop", optionalDependencies: { "@x/shop": "workspace:*" } }));
    const changed = await reader.read(folder, stories);
    assert.deepEqual(read, [desktopManifest]);
    assert.deepEqual(changed["story-app"]?.dependsOn, ["story-till", "story-shop"]);
    assert.equal(changed["story-app"]?.files, first["story-app"]?.files, "manifest changes retain the code survey");
    await rm(desktopManifest);
    const removed = await reader.read(folder, stories);
    assert.deepEqual(removed["story-app"]?.dependsOn, ["story-till"]);
    assert.deepEqual(removed["story-bank"]?.dependsOn, [], "a removed manifest no longer identifies a package");
  } finally {
    await removeTemp(folder);
  }
});

async function writePackages(folder: string, packages: Readonly<Record<string, Readonly<Record<string, string>>>>): Promise<void> {
  for (const [name, files] of Object.entries(packages)) {
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(folder, "packages", name, file)), { recursive: true });
      await writeFile(path.join(folder, "packages", name, file), text);
    }
  }
}

const tillAndBank = {
  till: {
    "package.json": JSON.stringify({ name: "@x/till", exports: { ".": "./src/index.ts", "./receipts": "./src/receipts.ts" } }),
    "src/index.ts": 'export * from "./prices.js";\nexport { receipt as makeReceipt } from "./receipts.js";\n',
    "src/prices.ts": "export const price = 1;\nexport type Money = number;\n",
    "src/receipts.ts": "export function receipt() { return 1; }\n",
    "src/prices.test.ts": 'import { price } from "./prices.js";\ntest("1.1 prices", () => price);\n',
    "src/receipts.test.ts": 'import { receipt } from "./receipts.js";\ntest("2.1 receipts", () => receipt);\n',
  },
  bank: {
    "package.json": JSON.stringify({ name: "@x/bank", exports: { ".": "./src/index.ts" } }),
    "src/index.ts": 'export { vault } from "./vault.js";\n',
    "src/vault.ts": "export const vault = 1;\n",
  },
};
const tillAndBankStories = [
  { id: "story-till", title: "Till", capabilities: [{ id: "cap-prices", title: "1 · Prices" }, { id: "cap-receipts", title: "2 · Receipts" }] },
  { id: "story-bank", title: "Bank", capabilities: [{ id: "cap-vault", title: "1 · Vault" }] },
];

const edgeLines = (survey: StorySurvey | undefined): string[] =>
  (survey?.edges ?? []).map((edge) => `${edge.from ?? "-"} > ${edge.story}:${edge.to ?? "-"} ${edge.typeOnly ? "types" : "value"}`).sort();

test("8.18 an import of another story's name is an edge from its file's capability to the capability of the file defining it, type-only when every import behind it is", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-edges-"));
  const stories = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "1 · Cart" }, { id: "cap-pay", title: "2 · Pay" }] }, ...tillAndBankStories] } as unknown as AnnotatedTree;
  try {
    await writePackages(folder, {
      ...tillAndBank,
      shop: {
        "package.json": JSON.stringify({ name: "@x/shop" }),
        "src/cart.ts": 'import { price, makeReceipt } from "@x/till";\nimport type { Money } from "@x/till";\nexport const cart: Money = price + makeReceipt();\n',
        "src/pay.ts": 'import { type Money } from "@x/till";\nexport const pay = (): Promise<Money> => import("@x/till/receipts").then(({ receipt }) => receipt());\n',
        "src/cart.test.ts": 'import { cart } from "./cart.js";\nimport { vault } from "@x/bank";\ntest("1.1 cart", () => cart + vault);\n',
        "src/pay.test.ts": 'import { pay } from "./pay.js";\ntest("2.1 pay", () => pay);\n',
      },
    });
    const survey = await codeSurveyReader().read(folder, stories);
    assert.deepEqual(edgeLines(survey["story-shop"]), [
      "cap-cart > story-till:cap-prices value",
      "cap-cart > story-till:cap-receipts value",
      "cap-pay > story-till:cap-prices types",
      "cap-pay > story-till:cap-receipts value",
    ], "a test's import of the bank makes no edge");
    assert.deepEqual(survey["story-shop"]?.edges?.find((edge) => edge.from === "cap-pay" && edge.to === "cap-prices")?.files, [{ from: "src/pay.ts", to: "src/prices.ts", typeOnly: true }]);
    assert.deepEqual(edgeLines(survey["story-till"]), []);
  } finally {
    await removeTemp(folder);
  }
});

test("8.19 a derived edge with no capability at an end is kept as a story edge naming the files that cause it", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-story-edges-"));
  const stories = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "1 · Cart" }] }, ...tillAndBankStories] } as unknown as AnnotatedTree;
  try {
    await writePackages(folder, {
      ...tillAndBank,
      shop: {
        "package.json": JSON.stringify({ name: "@x/shop" }),
        "src/cart.ts": 'import { vault } from "@x/bank";\nexport const cart = vault;\n',
        "src/loose.ts": 'export { price } from "@x/till";\n',
        "src/cart.test.ts": 'import { cart } from "./cart.js";\ntest("1.1 cart", () => cart);\n',
      },
    });
    const survey = await codeSurveyReader().read(folder, stories);
    assert.deepEqual(survey["story-shop"]?.edges, [
      { story: "story-bank", from: "cap-cart", typeOnly: false, files: [{ from: "src/cart.ts", to: "src/vault.ts", typeOnly: false }] },
      { story: "story-till", to: "cap-prices", typeOnly: false, files: [{ from: "src/loose.ts", to: "src/prices.ts", typeOnly: false, forwarder: true }] },
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.31 an edge file whose source declares nothing of its own, imports nothing of its own package and passes on names from one other story's package is marked a forwarder", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-forwarders-"));
  const stories = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [] }, ...tillAndBankStories] } as unknown as AnnotatedTree;
  try {
    await writePackages(folder, {
      ...tillAndBank,
      shop: {
        "package.json": JSON.stringify({ name: "@x/shop" }),
        "src/forward.ts": 'import { price } from "@x/till";\nexport { price };\nexport type { Money } from "@x/till";\n',
        "src/declares.ts": 'export { price } from "@x/till";\nexport const tax = 1;\n',
        "src/own.ts": 'export { price } from "@x/till";\nexport { tax } from "./declares.js";\n',
        "src/two.ts": 'export { price } from "@x/till";\nexport { vault } from "@x/bank";\n',
      },
    });
    const survey = await codeSurveyReader().read(folder, stories);
    const forwarders = (survey["story-shop"]?.edges ?? []).flatMap((edge) => edge.files).filter((file) => file.forwarder === true).map((file) => file.from);
    assert.deepEqual([...new Set(forwarders)], ["src/forward.ts"]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.33 an edge file the checkout's storytree.check.json declares as a build step or a cleanup, by its path and the package it reaches, is marked with that kind", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-plumbing-"));
  const stories = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [] }, ...tillAndBankStories] } as unknown as AnnotatedTree;
  try {
    await writePackages(folder, {
      ...tillAndBank,
      shop: {
        "package.json": JSON.stringify({ name: "@x/shop" }),
        "src/build.ts": 'import { price } from "@x/till";\nimport { vault } from "@x/bank";\nexport const built = price + vault;\n',
        "src/remove.ts": 'import { vault } from "@x/bank";\nexport const removed = vault;\n',
        "src/sell.ts": 'import { price } from "@x/till";\nexport const sold = price;\n',
      },
    });
    await writeFile(path.join(folder, "storytree.check.json"), JSON.stringify({ placement: { plumbing: [
      { from: "packages/shop/src/build.ts", to: "till", kind: "build step", said: "test", on: "2026-10-22" },
      { from: "packages/shop/src/remove.ts", to: "bank", kind: "cleanup", said: "test", on: "2026-10-22" },
    ] } }));
    const survey = await codeSurveyReader().read(folder, stories);
    const marks = (survey["story-shop"]?.edges ?? []).flatMap((edge) => edge.files.map((file) => `${file.from} > ${edge.story} ${file.plumbing ?? "-"}`));
    assert.deepEqual([...new Set(marks)].sort(), ["src/build.ts > story-bank -", "src/build.ts > story-till build step", "src/remove.ts > story-bank cleanup", "src/sell.ts > story-till -"]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.45 an import between two capabilities' source files in one story is an edge to its own story, from the importer's capability to the defining file's, type-only when every import behind it is; one capability's own imports make none", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-inner-edges-"));
  const stories = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "1 · Cart" }, { id: "cap-pay", title: "2 · Pay" }, { id: "cap-tax", title: "3 · Tax" }] }] } as unknown as AnnotatedTree;
  try {
    await writePackages(folder, {
      shop: {
        "package.json": JSON.stringify({ name: "@x/shop", exports: { "./pay": "./src/pay.ts" } }),
        "src/cart.ts": 'import { rate } from "./tax/index.js";\nimport { pay } from "@x/shop/pay";\nimport { line } from "./line.js";\nexport const cart = rate + pay() + line;\n',
        "src/line.ts": "export const line = 1;\n",
        "src/tax/index.ts": 'export { rate } from "./rate.js";\n',
        "src/tax/rate.ts": "export const rate = 1;\n",
        "src/pay.ts": 'import type { Rate } from "./tax/types.js";\nexport const pay = (): Rate => 1;\n',
        "src/tax/types.ts": "/** Capability 3 · Tax. */\nexport type Rate = number;\n",
        "src/cart.test.ts": 'import { cart } from "./cart.js";\nimport { line } from "./line.js";\ntest("1.1 cart", () => cart + line);\n',
        "src/pay.test.ts": 'import { pay } from "./pay.js";\ntest("2.1 pay", () => pay);\n',
        "src/tax.test.ts": 'import { rate } from "./tax/index.js";\nimport type { Rate } from "./tax/types.js";\ntest("3.1 tax", () => rate);\n',
      },
    });
    const survey = await codeSurveyReader().read(folder, stories);
    assert.deepEqual(edgeLines(survey["story-shop"]), [
      "cap-cart > story-shop:cap-pay value",
      "cap-cart > story-shop:cap-tax value",
      "cap-pay > story-shop:cap-tax types",
    ], "cart's import of its own line makes no edge");
    assert.deepEqual(survey["story-shop"]?.edges?.find((edge) => edge.from === "cap-cart" && edge.to === "cap-tax")?.files, [{ from: "src/cart.ts", to: "src/tax/rate.ts", typeOnly: false }]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.46 a source file calling composeParts with a literal kind is an edge from its capability to the capability of the file defining each part of that kind its package's story dependencies declare in their storytree manifests", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-manifest-edges-"));
  const stories = { arcs: [], stories: [
    { id: "story-host", title: "Host", capabilities: [{ id: "cap-tools", title: "1 · Tools" }] },
    { id: "story-lib", title: "Lib", capabilities: [{ id: "cap-rounds", title: "1 · Rounds" }, { id: "cap-guide", title: "2 · Guide" }] },
    { id: "story-other", title: "Other", capabilities: [{ id: "cap-else", title: "1 · Else" }] },
  ] } as unknown as AnnotatedTree;
  try {
    await writePackages(folder, {
      host: {
        "package.json": JSON.stringify({ name: "@x/host", dependencies: { "@x/lib": "workspace:*" } }),
        "src/parts/tools.ts": 'import { composeParts } from "@x/loader";\nexport default await composeParts(import.meta.url, "tools");\n',
        "src/parts.test.ts": 'import tools from "./parts/tools.js";\ntest("1.1 tools", () => tools);\n',
      },
      lib: {
        "package.json": JSON.stringify({ name: "@x/lib", exports: { "./tools": "./src/tools/index.ts", "./guide": "./src/guide.ts" },
          storytree: { tools: [{ from: "./tools", export: "toolParts" }], guidance: [{ from: "./guide", export: "guide" }] } }),
        "src/tools/index.ts": 'export { toolParts } from "./rounds.js";\n',
        "src/tools/rounds.ts": "export const toolParts = [];\n",
        "src/guide.ts": "export const guide = [];\n",
        "src/rounds.test.ts": 'import { toolParts } from "./tools/rounds.js";\ntest("1.1 rounds", () => toolParts);\n',
        "src/guide.test.ts": 'import { guide } from "./guide.js";\ntest("2.1 guide", () => guide);\n',
      },
      other: {
        "package.json": JSON.stringify({ name: "@x/other", exports: { "./tools": "./src/tools.ts" }, storytree: { tools: [{ from: "./tools", export: "toolParts" }] } }),
        "src/tools.ts": "export const toolParts = [];\n",
        "src/tools.test.ts": 'import { toolParts } from "./tools.js";\ntest("1.1 else", () => toolParts);\n',
      },
    });
    const survey = await codeSurveyReader().read(folder, stories);
    assert.deepEqual(edgeLines(survey["story-host"]), ["cap-tools > story-lib:cap-rounds value"]);
    assert.deepEqual(survey["story-host"]?.edges?.[0]?.files, [{ from: "src/parts/tools.ts", to: "src/tools/rounds.ts", typeOnly: false }]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.9 the app survey includes desktop source and resolves its imports as the same story", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-desktop-"));
  const app = { arcs: [], stories: [{ id: "app", title: "The app", capabilities: [{ id: "projects", title: "2 · Projects" }] }] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/app/src"), { recursive: true });
    await mkdir(path.join(folder, "apps/desktop/src/view"), { recursive: true });
    await writeFile(path.join(folder, "packages/app/src/projects.ts"), "export const projects = true;\n");
    await writeFile(path.join(folder, "packages/app/src/projects.test.ts"), 'import { view } from "../../../apps/desktop/src/view/view.js";\ntest("2.5 Projects view", () => view);\n');
    const projectsImport = path.posix.relative("apps/desktop/src/view", "packages/app/src/projects.js");
    await writeFile(path.join(folder, "apps/desktop/src/view/view.ts"), `import { projects } from "${projectsImport}";\nexport const view = projects;\n`);
    const survey = await codeSurveyReader().read(folder, app);
    assert.deepEqual(survey["app"]?.files, [
      { path: "src/projects.ts", lines: 1, capability: "projects" },
      { path: "../../apps/desktop/src/view/view.ts", lines: 2, capability: "projects" },
    ]);
    assert.deepEqual(survey["app"]?.imports, [{ from: "../../apps/desktop/src/view/view.ts", to: "src/projects.ts" }]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.11 a caller may survey its current worktree while the forest default still surveys main", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-checkout-"));
  const main = path.join(folder, "main");
  const worktree = path.join(folder, "worktree");
  try {
    await mkdir(path.join(main, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(main, "packages/shop/src/claim.ts"), "export const claim = 1;\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: main, stdio: "pipe", windowsHide: true });
    git("init");
    git("add", ".");
    git("-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "survey fixture");
    git("worktree", "add", "--detach", worktree, "HEAD");
    await writeFile(path.join(worktree, "packages/shop/src/claim.ts"), "export const claim = 1;\nexport const changed = 2;\n");
    const defaultSurvey = await codeSurveyReader().read(worktree, tree);
    const currentSurvey = await codeSurveyReader({ checkout: "current" }).read(worktree, tree);
    assert.equal(defaultSurvey["story-shop"]?.files[0]?.lines, 1);
    assert.equal(currentSurvey["story-shop"]?.files[0]?.lines, 2);
    const nested = await codeSurveyReader({ checkout: "current" }).read(path.join(worktree, "packages/shop/src"), tree);
    assert.equal(nested["story-shop"]?.files[0]?.lines, 2);
  } finally {
    await removeTemp(folder);
  }
});

test("8.11 8.5 merged surveys follow two workspace landings without touching local files and retain unchanged stories", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-landings-"));
  const main = path.join(folder, "main");
  const workspace = path.join(folder, "workspace");
  const origin = path.join(folder, "origin.git");
  const stories = { ...tree, stories: [...tree.stories, { id: "story-bank", title: "Bank", capabilities: [] }] } as unknown as AnnotatedTree;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = (cwd: string) => {
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  };
  try {
    await mkdir(path.join(main, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(main, "packages/shop/src/kept.ts"), "export const kept = 1;\n");
    await mkdir(path.join(main, "packages/bank/src"), { recursive: true });
    await writeFile(path.join(main, "packages/bank/src/bank.ts"), "export const bank = 1;\n");
    git(main, "init", "-b", "main");
    commit(main);
    const primaryHead = git(main, "rev-parse", "HEAD");
    git(folder, "init", "--bare", origin);
    git(main, "remote", "add", "origin", origin);
    git(main, "push", "origin", "main");
    git(main, "worktree", "add", "--detach", workspace, "HEAD");
    const reader = codeSurveyReader();
    const first = await reader.read(workspace, stories);
    assert.deepEqual(first["story-shop"]?.files, [{ path: "src/kept.ts", lines: 1 }]);
    await writeFile(path.join(main, "packages/shop/src/kept.ts"), "export const dirty = 2;\nexport const local = 3;\n");
    await writeFile(path.join(main, "packages/shop/src/claim.ts"), "export const untracked = 9;\n");
    const status = git(main, "status", "--porcelain");
    for (const [name, text] of [
      ["claim.ts", "export const claim = 1;\nexport const landed = 2;\n"],
      ["next.ts", "export const next = 3;\n"],
    ]) {
      await writeFile(path.join(workspace, "packages/shop/src", name!), text!);
      commit(workspace);
      git(workspace, "push", "origin", "HEAD:main");
      const landed = await reader.read(main, stories);
      assert.equal(landed["story-shop"]?.files.find(file => file.path === `src/${name}`)?.lines, name === "claim.ts" ? 2 : 1);
      assert.equal(landed["story-shop"]?.files.find(file => file.path === "src/kept.ts")?.lines, 1);
      assert.equal((await reader.read(workspace, stories))["story-shop"], landed["story-shop"]);
      assert.equal(landed["story-bank"], first["story-bank"], "an unchanged story retains its survey across landings");
      assert.equal(git(main, "rev-parse", "HEAD"), primaryHead);
      assert.equal(git(main, "status", "--porcelain"), status);
    }
    assert.equal(await readFile(path.join(main, "packages/shop/src/claim.ts"), "utf8"), "export const untracked = 9;\n");
    assert.equal(await readFile(path.join(main, "packages/shop/src/kept.ts"), "utf8"), "export const dirty = 2;\nexport const local = 3;\n");
    const current = await codeSurveyReader({ checkout: "current" }).read(main, tree);
    assert.equal(current["story-shop"]?.files.find(file => file.path === "src/kept.ts")?.lines, 2);
    await mkdir(path.join(workspace, "packages/shop/test"), { recursive: true });
    await writeFile(path.join(workspace, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", exports: { "./claim": "./src/claim.ts" } }));
    await writeFile(path.join(workspace, "packages/shop/test/helper.ts"), 'export { claim } from "@x/shop/claim";\n');
    await writeFile(path.join(workspace, 'packages/shop/test/雪 space.test.ts'), 'import { claim } from "./helper.js";\ntest("3.1 a claim holds", () => claim());\n');
    await rm(path.join(workspace, "packages/shop/src/next.ts"));
    commit(workspace);
    git(workspace, "push", "origin", "HEAD:main");
    const last = await reader.read(main, stories);
    assert.equal(last["story-shop"]?.files.find(file => file.path === "src/claim.ts")?.capability, "cap-claims");
    assert.equal(last["story-shop"]?.files.some(file => file.path === "src/next.ts"), false);
    assert.ok(last["story-shop"]?.tests?.some(file => file.path === "test/雪 space.test.ts"));
    git(main, "remote", "set-url", "origin", path.join(folder, "missing.git"));
    assert.equal((await reader.read(main, stories))["story-shop"], last["story-shop"], "offline retains fetched main");
  } finally {
    await removeTemp(folder);
  }
});

test("8.11 a stalled origin is bounded, shared across worktrees and readers, and leaves the event loop free", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-stall-"));
  const sockets = new Set<import("node:net").Socket>();
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    sockets.add(socket);
    socket.on("error", () => {});
    socket.resume();
    socket.on("close", () => sockets.delete(socket));
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as import("node:net").AddressInfo;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe", windowsHide: true });
    git("init", "-b", "main");
    git("-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture");
    const workspace = path.join(folder, "workspace");
    git("worktree", "add", "--detach", workspace, "HEAD");
    git("remote", "add", "origin", `git://127.0.0.1:${address.port}/stall.git`);
    const started = Date.now();
    let finished = false;
    const readings = Promise.allSettled([codeSurveyReader().read(folder, tree), codeSurveyReader().read(workspace, tree)]).then(result => { finished = true; return result; });
    await quietFor(() => finished, 50, "the readings finishing while Git is still waiting");
    const results = await readings;
    assert.ok(results.every(result => result.status === "rejected"));
    assert.equal(connections, 1, "the two readers share the same pending fetch");
    assert.ok(Date.now() - started < 15_000, "Git's timeout bounds a nonresponsive origin");
    await waitUntil(() => sockets.size === 0, 5_000, "the stalled fetch's connection to close: no git process the reading started outlives it");
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await removeTemp(folder);
  }
});

test("8.11 an unreachable origin with no fetched main fails instead of presenting workspace code as merged", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-offline-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe", windowsHide: true });
    git("init", "-b", "main");
    git("remote", "add", "origin", path.join(folder, "missing.git"));
    await assert.rejects(codeSurveyReader().read(folder, tree), /merged.*origin\/main/i);
  } finally {
    await removeTemp(folder);
  }
});

test("8.11 an origin with no fetchable main is refused in words naming why, whether the origin has no main or cannot be read, and the refusal is told apart by its message alone", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-no-main-"));
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true });
  try {
    const origin = path.join(folder, "origin.git");
    const checkout = path.join(folder, "checkout");
    git(folder, "init", "--quiet", "--bare", "-b", "master", origin);
    git(folder, "init", "--quiet", "-b", "master", checkout);
    git(checkout, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "fixture");
    git(checkout, "remote", "add", "origin", origin);
    git(checkout, "push", "--quiet", "origin", "master");
    const refused = async (why: RegExp) => {
      const error = await codeSurveyReader().read(checkout, tree).then(() => undefined, (failed: Error) => failed);
      assert.ok(error instanceof Error, "the survey is refused, not read from the workspace");
      assert.equal(noMergedMain(new Error(error.message)), true);
      assert.match(error.message, why);
    };
    await refused(/remote ref.*main/i);
    git(checkout, "remote", "set-url", "origin", path.join(folder, "missing.git"));
    await refused(/missing\.git/);
    assert.equal(noMergedMain(new Error("Git returned an incomplete survey blob.")), false);
  } finally {
    await removeTemp(folder);
  }
});

test("8.35 the survey's Git runs no program its repository's settings name, and its fetch of main is skipped, with the reason, when those settings name an upload program, an ssh command or a credential helper", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-config-"));
  const checkout = path.join(folder, "checkout");
  const other = path.join(folder, "other");
  const origin = path.join(folder, "origin.git");
  const marker = path.join(folder, "ran.txt").replaceAll("\\", "/");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = (cwd: string) => {
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
  };
  const land = async (lines: number) => {
    await writeFile(path.join(other, "packages/shop/src/claim.ts"), Array.from({ length: lines }, (_, at) => `export const line${at} = ${at};\n`).join(""));
    commit(other);
    git(other, "push", "--quiet", "origin", "main");
  };
  const ran = () => readFile(marker, "utf8").catch(() => "");
  const claimLines = async (reading: Promise<Record<string, StorySurvey>>) => (await reading)["story-shop"]?.files[0]?.lines;
  const fetchSaid = () => {
    try {
      git(checkout, "-c", "protocol.allow=never", ...["https", "ssh", "file", "git"].flatMap(name => ["-c", `protocol.${name}.allow=always`]),
        "fetch", "--quiet", "--no-tags", "--no-auto-maintenance", "--no-recurse-submodules", "--no-write-fetch-head", "origin", "+refs/heads/main:refs/remotes/origin/main");
      return "it succeeded";
    } catch (failed) {
      return String((failed as { stderr?: string }).stderr ?? failed).split("\n").filter(line => line.trim()).slice(0, 2).join(" | ");
    }
  };
  const fetched = async (reader: ReturnType<typeof codeSurveyReader>, lines: number, what: string) => {
    let last: number | undefined;
    await waitUntil(async () => (last = await claimLines(reader.read(checkout, tree))) === lines, 10_000, what).catch(async (error: Error) => {
      const locks = (await readdir(path.join(checkout, ".git"), { recursive: true })).filter(name => name.endsWith(".lock"));
      throw new Error(`${error.message}; the survey last answered ${last} lines; a fetch run here said: ${fetchSaid()}; locks under .git: ${locks.join(", ") || "none"}`, { cause: error });
    });
  };
  try {
    const script = async (name: string, tail = "") => {
      const file = path.join(folder, `${name}.sh`);
      await writeFile(file, `#!/bin/sh\necho ${name} >> "${marker}"\n${tail}`);
      await chmod(file, 0o755);
      return file.replaceAll("\\", "/");
    };
    const hooks = path.join(folder, "hooks");
    await mkdir(hooks);
    for (const hook of ["reference-transaction", "post-index-change", "post-checkout"]) {
      await writeFile(path.join(hooks, hook), `#!/bin/sh\necho ${hook} >> "${marker}"\n`);
      await chmod(path.join(hooks, hook), 0o755);
    }
    await mkdir(path.join(checkout, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(checkout, "packages/shop/src/claim.ts"), "export const claim = 1;\n");
    git(folder, "init", "--quiet", "--bare", "-b", "main", origin);
    git(checkout, "init", "--quiet", "-b", "main");
    git(checkout, "remote", "add", "origin", origin);
    commit(checkout);
    git(checkout, "push", "--quiet", "origin", "main");
    git(folder, "clone", "--quiet", "--", origin, other);
    git(checkout, "config", "core.fsmonitor", await script("fsmonitor"));
    git(checkout, "config", "core.hooksPath", hooks.replaceAll("\\", "/"));
    await writeFile(path.join(checkout, "packages/shop/src/local.ts"), "export const local = 1;\n");
    await land(2);

    const reader = codeSurveyReader();
    await fetched(reader, 2, "an ordinary origin still fetched");
    await importedSource(checkout, file => readFile(file, "utf8"));
    assert.equal(await ran(), "", "no hook nor file monitor ran");

    let lines = 2;
    for (const [key, value] of [["remote.origin.uploadpack", `${await script("uploadpack", 'exec git-upload-pack "$@"\n')}`],
      ["core.sshCommand", await script("ssh")], ["credential.helper", await script("credential")]] as const) {
      git(checkout, "config", key, value);
      await land(++lines);
      assert.equal(await claimLines(reader.read(checkout, tree)), 2, `${key} skips the fetch and the survey stays on the main already fetched`);
      git(checkout, "config", "--unset", key);
    }
    git(checkout, "config", "protocol.ext.allow", "always");
    git(checkout, "remote", "set-url", "origin", `ext::${(await script("ext")).replaceAll(" ", "% ")}`);
    assert.equal(await claimLines(reader.read(checkout, tree)), 2);
    assert.equal(await ran(), "", "nothing the settings name ran");

    git(checkout, "remote", "set-url", "origin", origin);
    await fetched(reader, lines, "the fetch resumed with the settings gone");
    git(checkout, "update-ref", "-d", "refs/remotes/origin/main");
    await rm(marker);
    git(checkout, "config", "core.sshCommand", await script("ssh"));
    await assert.rejects(codeSurveyReader().read(checkout, tree), (error: Error) =>
      /origin\/main/.test(error.message) && /core\.sshcommand/i.test(String((error.cause as Error | undefined)?.message)));
    assert.equal(await ran(), "");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("8.27 a start's reader answers its first ask from the main already fetched while it fetches, and its next ask waits on that fetch and surveys what it brought", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-start-"));
  const checkout = path.join(folder, "checkout");
  const other = path.join(folder, "other");
  const origin = path.join(folder, "origin.git");
  const sockets = new Set<import("node:net").Socket>();
  let connections = 0;
  const server = createServer(socket => {
    connections++;
    sockets.add(socket);
    socket.on("error", () => {});
    socket.resume();
    socket.on("close", () => sockets.delete(socket));
  });
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = (cwd: string) => {
    git(cwd, "add", ".");
    git(cwd, "-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
  };
  const claimLines = async (reading: Promise<Record<string, StorySurvey>>) => (await reading)["story-shop"]?.files[0]?.lines;
  try {
    await mkdir(path.join(checkout, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(checkout, "packages/shop/src/claim.ts"), "export const claim = 1;\n");
    git(folder, "init", "--bare", "-b", "main", origin);
    git(checkout, "init", "-b", "main");
    git(checkout, "remote", "add", "origin", origin);
    commit(checkout);
    git(checkout, "push", "--quiet", "origin", "main");
    git(folder, "clone", "--quiet", "--", origin, other);
    await writeFile(path.join(other, "packages/shop/src/claim.ts"), "export const claim = 1;\nexport const landed = 2;\n");
    commit(other);
    git(other, "push", "--quiet", "origin", "main");

    const start = codeSurveyReader({ startFromFetched: true });
    assert.equal(await claimLines(start.read(checkout, tree)), 1, "the first ask answers from the main already fetched");
    assert.equal(await claimLines(start.read(checkout, tree)), 2, "the next ask surveys the newer main that fetch brought");

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as import("node:net").AddressInfo;
    git(other, "worktree", "add", "--quiet", "--detach", path.join(folder, "stalled"), "HEAD");
    const stalled = path.join(folder, "stalled");
    git(stalled, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(stalled, "remote", "set-url", "origin", `git://127.0.0.1:${address.port}/stall.git`);
    const restarted = codeSurveyReader({ startFromFetched: true });
    assert.equal(await claimLines(restarted.read(stalled, tree)), 2);
    assert.equal(connections, 1, "the start's fetch was asked for");
    assert.equal(sockets.size, 1, "and is still open when the first answer lands");
    assert.equal(await claimLines(restarted.read(stalled, tree)), 2, "a fetch that fails leaves the next ask on the main already fetched");
    assert.equal(connections, 1, "the next ask waits on the start's fetch rather than starting another");
    await waitUntil(() => sockets.size === 0, 5_000, "the start's fetch's connection to close: no git process the reading started outlives it");
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await removeTemp(folder);
  }
});

test("8.16 a survey read on a worker thread answers what one read in place does, and the asking thread's event loop stays free", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-worker-"));
  const reader = offThreadSurveyReader(new URL("./survey-worker.ts", import.meta.url), { execArgv: ["--import", "tsx"] });
  try {
    const root = path.join(folder, "packages", "shop");
    await mkdir(path.join(root, "src"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@x/shop" }));
    const body = Array.from({ length: 120 }, (_, n) => `export function step${n}(a: number): number { return a * ${n} + [${n}, ${n + 1}].reduce((x, y) => x + y, 0); }`).join("\n");
    for (let n = 0; n < 300; n++) {
      await writeFile(path.join(root, `src/part${n}.ts`), `${body}\n`);
      await writeFile(path.join(root, `src/part${n}.test.ts`), `import { step0 } from "./part${n}.js";\ntest("3.${n + 1} part ${n} steps", () => step0(1));\n`);
    }
    const busy = async <T>(read: () => Promise<T>) => {
      const start = performance.eventLoopUtilization();
      const result = await read();
      return { result, utilization: performance.eventLoopUtilization(start).utilization };
    };
    const offThread = await busy(() => reader.read(folder, tree));
    const inPlace = await busy(() => codeSurveyReader().read(folder, tree));
    assert.deepEqual(offThread.result, inPlace.result);
    assert.equal(offThread.result["story-shop"]?.files?.length, 300);
    assert.ok(offThread.utilization < 0.5 && offThread.utilization < inPlace.utilization / 2,
      `the asking thread's loop was busy ${(offThread.utilization * 100).toFixed(0)}% of an off-thread read, ${(inPlace.utilization * 100).toFixed(0)}% of one in place`);
  } finally {
    await reader.close();
    await removeTemp(folder);
  }
});

test("8.16 a process holding an open off-thread reader that answered once exits by itself", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-unref-"));
  try {
    const src = path.join(folder, "packages", "shop", "src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "value.ts"), "export const value = 1;\n");
    const script = `import { offThreadSurveyReader } from ${JSON.stringify(new URL("./read-survey.ts", import.meta.url).href)};
const reader = offThreadSurveyReader(new URL(${JSON.stringify(new URL("./survey-worker.ts", import.meta.url).href)}), { execArgv: ["--import", "tsx"] });
const survey = await reader.read(${JSON.stringify(folder)}, ${JSON.stringify(tree)});
console.log(survey["story-shop"].files.length);`;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
    let out = "";
    let exited: { code: number | null; out: string } | undefined;
    child.stdout.on("data", chunk => { out += chunk; });
    child.on("exit", code => { exited = { code, out }; });
    try {
      await waitUntil(() => exited, 30_000, "the process that answered once to exit by itself");
    } finally {
      if (exited === undefined) child.kill();
    }
    assert.deepEqual(exited, { code: 0, out: "1\n" });
  } finally {
    await removeTemp(folder);
  }
});

test("8.25 a start whose fetched main is the commit last surveyed, with the same plan and survey code, answers from the kept survey without reading a file", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-kept-"));
  const checkout = path.join(folder, "checkout");
  const kept = path.join(folder, "kept");
  const code = path.join(folder, "code");
  const here = path.dirname(fileURLToPath(import.meta.url));
  await mkdir(path.join(code, "src"), { recursive: true });
  await symlink(path.resolve(here, "../../node_modules"), path.join(code, "node_modules"), "junction");
  for (const name of await readdir(here)) if (name.endsWith(".ts") && !name.endsWith(".test.ts")) await copyFile(path.join(here, name), path.join(code, "src", name));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: checkout, encoding: "utf8", stdio: "pipe", windowsHide: true }).trim();
  const commit = () => {
    git("add", ".");
    git("-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "fixture");
    git("push", "--quiet", "origin", "main");
  };
  const start = () => offThreadSurveyReader(path.join(code, "src", "survey-worker.ts"), { execArgv: ["--import", "tsx"], keptIn: kept });
  const surveyed = async (plan: AnnotatedTree) => {
    const reader = start();
    try {
      return await reader.read(checkout, plan);
    } finally {
      await reader.close();
    }
  };
  const forgetContents = async () => {
    for (const line of git("ls-tree", "-r", "HEAD", "packages/shop").split("\n")) {
      const sha = line.split(/\s+/)[2]!;
      const object = path.join(checkout, ".git/objects", sha.slice(0, 2), sha.slice(2));
      await chmod(object, 0o666);
      await rm(object);
    }
  };
  try {
    const src = path.join(checkout, "packages/shop/src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim holds", () => claim);\n');
    execFileSync("git", ["init", "-b", "main", checkout], { stdio: "pipe", windowsHide: true });
    execFileSync("git", ["init", "--bare", path.join(folder, "origin.git")], { stdio: "pipe", windowsHide: true });
    git("remote", "add", "origin", path.join(folder, "origin.git"));
    commit();
    const first = await surveyed(tree);
    assert.deepEqual(first["story-shop"]?.files, [{ path: "src/claim.ts", lines: 1, capability: "cap-claims" }]);

    await forgetContents();
    assert.deepEqual(await surveyed(tree), first, "main unmoved and the same plan: no file is read");
    const renamed = { arcs: [], stories: [{ ...tree.stories[0], capabilities: [{ id: "cap-claims", title: "3 · Claimed" }] }] } as unknown as AnnotatedTree;
    await assert.rejects(surveyed(renamed), "another plan is surveyed afresh, reading the files");
    await appendFile(path.join(code, "src", "code-survey.ts"), "// changed\n");
    await assert.rejects(surveyed(tree), "a change to the survey's code beside its worker surveys afresh, reading the files");

    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\nexport const twice = 2;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim still holds", () => claim);\n');
    commit();
    const moved = await surveyed(tree);
    assert.equal(moved["story-shop"]?.files[0]?.lines, 2, "a newer main is surveyed afresh");
    await forgetContents();
    assert.deepEqual(await surveyed(tree), moved, "and kept in its turn");
  } finally {
    await removeTemp(folder);
  }
});

test("8.42 a current-checkout reader given its code's name answers a fresh start on an unchanged checkout from the survey kept in its Git directory, reading no file", async () => {
  const folder = realpathSync.native(await mkdtemp(path.join(tmpdir(), "code-survey-kept-current-")));
  const src = path.join(folder, "packages/shop/src");
  const read: string[] = [];
  const surveyed = (code: string | undefined = "code-a") => codeSurveyReader({ checkout: "current", codeName: () => code, readFile: (file) => (read.push(file), readFile(file, "utf8")) }).read(folder, tree);
  const reads = async (code?: string) => {
    read.length = 0;
    const survey = await surveyed(code);
    return { survey, read: read.map((file) => path.relative(folder, file).split(path.sep).join("/")).sort() };
  };
  try {
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim holds", () => claim);\n');
    const first = await reads();
    assert.equal(first.read.length, 2, "a folder with no Git keeps nothing");
    assert.deepEqual((await reads()).read, first.read);

    execFileSync("git", ["init", "-q", "-b", "main", folder], { stdio: "pipe", windowsHide: true });
    assert.equal((await reads()).read.length, 2);
    const kept = await reads();
    assert.deepEqual(kept, { survey: first.survey, read: [] }, "an unchanged checkout is answered from the kept survey");
    assert.equal((await reads("code-b")).read.length, 2, "a survey kept by other code is not used");
    assert.equal((await reads(undefined)).read.length, 2, "a reader whose code has no name keeps nothing");

    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\nexport const twice = 2;\n");
    const changed = await reads();
    assert.equal(changed.survey["story-shop"]?.files[0]?.lines, 2, "a changed file is surveyed afresh");
    assert.deepEqual((await reads()).read, [], "and kept in its turn");
    await writeFile(path.join(src, "cart.ts"), "export const cart = 1;\n");
    assert.ok((await reads()).read.includes("packages/shop/src/cart.ts"), "an added file is read");
    await rm(path.join(src, "cart.ts"));
    assert.deepEqual((await reads()).survey, changed.survey, "a removed file leaves the survey");
    const renamed = { arcs: [], stories: [{ ...tree.stories[0], capabilities: [{ id: "cap-claims", title: "3 · Claimed" }] }] } as unknown as AnnotatedTree;
    read.length = 0;
    await codeSurveyReader({ checkout: "current", codeName: () => "code-a", readFile: (file) => (read.push(file), readFile(file, "utf8")) }).read(folder, renamed);
    assert.equal(read.length, 2, "another plan is surveyed afresh");
  } finally {
    await removeTemp(folder);
  }
});

test("8.43 the survey code's name changes when any of the survey's own source files changes, or its bundle does, and is none when they cannot be read", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-code-name-"));
  try {
    await writeFile(path.join(folder, "read-survey.ts"), "export const read = 1;\n");
    await writeFile(path.join(folder, "code-survey.ts"), "export const survey = 1;\n");
    await writeFile(path.join(folder, "code-survey.test.ts"), "test('8.1', () => {});\n");
    await writeFile(path.join(folder, "notes.md"), "not code\n");
    const at = pathToFileURL(path.join(folder, "read-survey.ts"));
    const name = surveyCodeName(at);
    assert.match(name ?? "", /^[0-9a-f]{64}$/);
    assert.equal(surveyCodeName(path.join(folder, "read-survey.ts")), name, "a path names it as its URL does");
    assert.equal(surveyCodeName(at.href), name);
    await writeFile(path.join(folder, "code-survey.test.ts"), "test('8.2', () => {});\n");
    await writeFile(path.join(folder, "notes.md"), "still not code\n");
    assert.equal(surveyCodeName(at), name, "a test or a file that is not code leaves it");
    await writeFile(path.join(folder, "code-survey.ts"), "export const survey = 2;\n");
    const changed = surveyCodeName(at);
    assert.notEqual(changed, name, "a change to any of its source files changes it, not only the file asking");

    const bundle = path.join(folder, "out");
    await mkdir(bundle);
    await writeFile(path.join(bundle, "main.js"), "var survey = 1;\n");
    const bundled = surveyCodeName(path.join(bundle, "main.js"));
    await writeFile(path.join(bundle, "main.js"), "var survey = 2;\n");
    assert.notEqual(surveyCodeName(path.join(bundle, "main.js")), bundled);

    assert.equal(surveyCodeName(path.join(folder, "gone", "read-survey.ts")), undefined);
    await mkdir(path.join(folder, "tests-only"));
    await writeFile(path.join(folder, "tests-only", "code-survey.test.ts"), "test('8.1', () => {});\n");
    assert.equal(surveyCodeName(path.join(folder, "tests-only", "code-survey.test.ts")), undefined, "a folder with no source names no code");
  } finally {
    await removeTemp(folder);
  }
});

test("8.17 a changed file is placed by its own declaration, a test file's by its titles' one number whatever other strings it passes to calls, else by the survey's inference, and a file outside every package or unreadable nowhere", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-owners-"));
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-cart", title: "4 · Cart" }] }] } as unknown as AnnotatedTree;
  try {
    const src = path.join(folder, "packages/shop/src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "cart.ts"), "// Capability 4 · Cart.\nexport const cart = 1;\n");
    await writeFile(path.join(src, "claim.ts"), "export const claim = 1;\n");
    await writeFile(path.join(src, "claim.test.ts"), 'import { claim } from "./claim.js";\ntest("3.1 a claim", () => claim);\n');
    await writeFile(path.join(src, "loose.ts"), "export const loose = 1;\n");
    await writeFile(path.join(src, "address.test.ts"), 'const lan = (rule: string) => rule.includes("192.168");\ntest("3.2 · the LAN keeps its rule and the route reaches only the library", () => lan("ufw") && allow.test("127.0.0.1:5432") && "ufw".includes("192.168"));\n');
    await writeFile(path.join(folder, "README.md"), "outside\n");
    const owners = await capabilitiesOfFiles(folder, ["packages/shop/src/address.test.ts", "packages/shop/src/cart.ts", "packages\\shop\\src\\claim.ts", "packages/shop/src/claim.test.ts", "packages/shop/src/loose.ts", "packages/shop/src/gone.ts", "README.md"], plan);
    assert.deepEqual([...owners], [
      ["packages/shop/src/address.test.ts", { capability: "cap-claims", inferred: false }],
      ["packages/shop/src/cart.ts", { capability: "cap-cart", inferred: false }],
      ["packages/shop/src/claim.test.ts", { capability: "cap-claims", inferred: false }],
      ["packages/shop/src/claim.ts", { capability: "cap-claims", inferred: true }],
    ]);
    const read: string[] = [];
    const surveyed = await capabilitiesOfFiles(folder, ["packages/shop/src/claim.ts"], plan, {
      readText: (file) => (read.push(file), file.endsWith(".ts") ? "export const claim = 1;\n" : undefined),
      survey: async () => ({ "story-shop": { files: [{ path: "src/claim.ts", lines: 1, capability: "cap-cart" }] } }) as never,
    });
    assert.deepEqual([...read].sort(), ["packages/shop/src/capability.json", "packages/shop/src/claim.ts"]);
    assert.deepEqual([...surveyed], [["packages/shop/src/claim.ts", { capability: "cap-cart", inferred: true }]]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.70 a file under plugins/<plugin>/ is placed in that plugin's story by the capability it declares, as a file under packages/<package>/ is in its story; a plugins/ file of no plugin story, a non-plugin story's name included, is placed nowhere", async () => {
  const plan = { arcs: [], stories: [
    { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-shop-tools", title: "2 · The read tools" }] },
    { id: "story-voice", title: "Talk to storytree by voice", plugin: "voice", capabilities: [{ id: "cap-listen", title: "1 · Listening" }, { id: "cap-read-tools", title: "2 · The read tools" }] },
  ] } as unknown as AnnotatedTree;
  const header = "// Capability 2 · The read tools\nexport const tools = 1;\n";
  const texts: Record<string, string> = {
    "plugins/voice/src/tools.ts": header,
    "plugins/voice/src/tools.test.ts": 'import { tools } from "./tools.js";\ntest("2.1 the read tools", () => tools);\n',
    "plugins/voice/src/plain.ts": "export const plain = 1;\n",
    "plugins/voicemail/src/tools.ts": header,
    "plugins/shop/src/tools.ts": header,
    "plugins/other/src/tools.ts": header,
    "packages/shop/src/tools.ts": header,
  };
  const owners = await capabilitiesOfFiles("/nowhere", Object.keys(texts), plan, { readText: (file) => texts[file], survey: async () => ({}) });
  assert.deepEqual([...owners], [
    ["plugins/voice/src/tools.ts", { capability: "cap-read-tools", inferred: false }],
    ["plugins/voice/src/tools.test.ts", { capability: "cap-read-tools", inferred: false }],
    ["packages/shop/src/tools.ts", { capability: "cap-shop-tools", inferred: false }],
  ]);
});

test("8.59 a file whose statements are only re-exports is placed in no capability, whatever its header declares, while a file with any other statement keeps its capability", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-barrels-"));
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-cart", title: "4 · Cart" }] }] } as unknown as AnnotatedTree;
  try {
    const src = path.join(folder, "packages/shop/src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "index.ts"), [
      "/** Capability 4 · Cart. */",
      '/// <reference path="./assets.d.ts" />',
      "// The shop's entry.",
      'export { cart, type Cart } from "./cart.js";',
      'export type { Claim } from "./claim.js";',
      "export * from './claim.js';",
      'export * as checkout from "./checkout.js";',
      "export {",
      "  loose,",
      '} from "./loose.js"',
      "",
    ].join("\n"));
    await writeFile(path.join(src, "mixed.ts"), '// Capability 4 · Cart.\nexport { cart } from "./cart.js";\nexport const total = 1;\n');
    await writeFile(path.join(src, "local.ts"), '// Capability 4 · Cart.\nimport { cart } from "./cart.js";\nexport { cart };\n');
    await writeFile(path.join(src, "notes.ts"), '// Capability 4 · Cart.\n/// <reference path="./assets.d.ts" />\n');
    const owners = await capabilitiesOfFiles(folder, ["packages/shop/src/index.ts", "packages/shop/src/mixed.ts", "packages/shop/src/local.ts", "packages/shop/src/notes.ts"], plan, {
      survey: async () => ({ "story-shop": { files: [{ path: "src/index.ts", lines: 4, capability: "cap-claims" }] } }) as never,
    });
    assert.deepEqual([...owners], [
      ["packages/shop/src/mixed.ts", { capability: "cap-cart", inferred: false }],
      ["packages/shop/src/local.ts", { capability: "cap-cart", inferred: false }],
      ["packages/shop/src/notes.ts", { capability: "cap-cart", inferred: false }],
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.38 each path given is placed in its checkout: its story and package, the desktop app's apps/desktop too, a file the survey does not read included, its capability when it declares one, and a path in no story's package nowhere", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-places-"));
  const shop = { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "4 · Cart" }] };
  const app = { id: "story_a93c6fb1a257", title: "Desktop app", capabilities: [{ id: "cap-packaged", title: "2 · Packaged app" }] };
  const plan = { arcs: [], stories: [shop, app] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/shop/src"), { recursive: true });
    await mkdir(path.join(folder, "packages/shop/scripts"), { recursive: true });
    await mkdir(path.join(folder, "apps/desktop"), { recursive: true });
    await writeFile(path.join(folder, "packages/shop/src/cart.ts"), "// Capability 4 · Cart.\nexport const cart = 1;\n");
    await writeFile(path.join(folder, "packages/shop/scripts/run.mjs"), "console.log(1);\n");
    await writeFile(path.join(folder, "apps/desktop/packaged-app.mjs"), "export {};\n");
    const cart = path.join(folder, "packages/shop/src/cart.ts");
    const places = await placeFiles(folder, [cart, "packages/shop/scripts/run.mjs", "apps/desktop/packaged-app.mjs", "packages/shop/src/new.ts", "README.md"], plan, { survey: async () => ({}) });
    const story = (one: { id: string; title: string }) => ({ id: one.id, title: one.title });
    assert.deepEqual(places, [
      { file: cart, path: "packages/shop/src/cart.ts", story: story(shop), package: "packages/shop", capability: "cap-cart", inferred: false },
      { file: "packages/shop/scripts/run.mjs", path: "packages/shop/scripts/run.mjs", story: story(shop), package: "packages/shop" },
      { file: "apps/desktop/packaged-app.mjs", path: "apps/desktop/packaged-app.mjs", story: story(app), package: "apps/desktop" },
      { file: "packages/shop/src/new.ts", path: "packages/shop/src/new.ts", story: story(shop), package: "packages/shop" },
      { file: "README.md", path: "README.md" },
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.38 a path inside a worktree nested in the folder's checkout is placed in that worktree, as it is in the main checkout", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-nested-"));
  const shop = { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "4 · Cart" }] };
  const plan = { arcs: [], stories: [shop] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/shop/src"), { recursive: true });
    await writeFile(path.join(folder, "packages/shop/src/cart.ts"), "// Capability 4 · Cart.\nexport const cart = 1;\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "pipe", windowsHide: true });
    git("init");
    git("add", ".");
    git("-c", "user.name=Survey test", "-c", "user.email=survey@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "survey fixture");
    const worktree = path.join(folder, ".claude/worktrees/lane");
    git("worktree", "add", "--detach", worktree, "HEAD");
    const cart = path.join(worktree, "packages/shop/src/cart.ts");
    const made = path.join(worktree, "packages/shop/src/new.ts");
    const places = await placeFiles(folder, [cart, made, "packages/shop/src/cart.ts"], plan, { survey: async () => ({}) });
    const story = { id: shop.id, title: shop.title };
    assert.deepEqual(places, [
      { file: cart, path: "packages/shop/src/cart.ts", story, package: "packages/shop", capability: "cap-cart", inferred: false },
      { file: made, path: "packages/shop/src/new.ts", story, package: "packages/shop" },
      { file: "packages/shop/src/cart.ts", path: "packages/shop/src/cart.ts", story, package: "packages/shop", capability: "cap-cart", inferred: false },
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.29 a declaration whose title is not the title of its number's capability in the file's story, a capability.json's, its exception's or a header's carried from another story, declares nothing: the file is placed by inference, or nowhere; a title that is its capability's declares", async () => {
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-settings", title: "2 · Settings" }, { id: "cap-caller", title: "3 · The caller" }] }] } as unknown as AnnotatedTree;
  const texts: Record<string, string> = {
    "packages/shop/src/caller.ts": "/**\n * Capability 2 · Agent activity log: who called.\n */\nexport const caller = 1;\n",
    "packages/shop/src/settings.ts": "// Capability 2 · settings, read and written.\nexport const settings = 1;\n",
    "packages/shop/src/moved/capability.json": JSON.stringify({ capability: "2 · Agent activity log", exceptions: { "kept.ts": "2 · SETTINGS, read", "stale.ts": "3 · Agent caller" } }),
    "packages/shop/src/moved/log.ts": "export const log = 1;\n",
    "packages/shop/src/moved/kept.ts": "export const kept = 1;\n",
    "packages/shop/src/moved/stale.ts": "export const stale = 1;\n",
  };
  const readText = (file: string) => texts[file];
  const sources = Object.keys(texts).filter((file) => file.endsWith(".ts"));
  const unsurveyed = await capabilitiesOfFiles("/nowhere", sources, plan, { readText, survey: async () => ({}) });
  assert.deepEqual([...unsurveyed], [
    ["packages/shop/src/settings.ts", { capability: "cap-settings", inferred: false }],
    ["packages/shop/src/moved/kept.ts", { capability: "cap-settings", inferred: false }],
  ]);
  const surveyed = await capabilitiesOfFiles("/nowhere", ["packages/shop/src/caller.ts", "packages/shop/src/moved/log.ts", "packages/shop/src/moved/stale.ts"], plan, {
    readText,
    survey: async () => ({ "story-shop": { files: ["src/caller.ts", "src/moved/log.ts", "src/moved/stale.ts"].map((path) => ({ path, lines: 1, capability: "cap-caller" })) } }) as never,
  });
  assert.deepEqual([...surveyed], [
    ["packages/shop/src/caller.ts", { capability: "cap-caller", inferred: true }],
    ["packages/shop/src/moved/log.ts", { capability: "cap-caller", inferred: true }],
    ["packages/shop/src/moved/stale.ts", { capability: "cap-caller", inferred: true }],
  ]);
});

test("8.73 · A non-code file under a story package's src, a shell script or SQL file among them, is placed by the capability.json at or above its folder: the exception naming it, else the folder's capability; a test file is not", async () => {
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "1 · Cart" }, { id: "cap-refunds", title: "2 · Refunds" }] }] } as unknown as AnnotatedTree;
  const texts: Record<string, string> = {
    "packages/shop/src/cart/capability.json": JSON.stringify({ capability: "1 · Cart", exceptions: { "deploy.sh": "2 · Refunds", "cart.test.ts": "1 · Cart" } }),
    "packages/shop/src/cart/deploy.sh": "#!/bin/sh\necho deploy\n",
    "packages/shop/src/cart/schema.sql": "select 1;\n",
    "packages/shop/src/cart/cart.test.ts": 'test("2.1 · refunds", () => 1);\n',
    "packages/shop/src/cart/bare.test.ts": 'test("no number", () => 1);\n',
    "packages/shop/run.sh": "#!/bin/sh\n",
  };
  const owners = await capabilitiesOfFiles("/nowhere", Object.keys(texts).filter((file) => !file.endsWith("capability.json")), plan, { readText: (file) => texts[file], survey: async () => ({}) });
  assert.deepEqual([...owners], [
    ["packages/shop/src/cart/deploy.sh", { capability: "cap-refunds", inferred: false }],
    ["packages/shop/src/cart/schema.sql", { capability: "cap-cart", inferred: false }],
    ["packages/shop/src/cart/cart.test.ts", { capability: "cap-refunds", inferred: false }],
  ]);
});

test("8.30 a story that owns several packages has each package's files surveyed under its capabilities, and its claims and tested numbers read from every one", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-packages-"));
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "1 · Cart" }, { id: "cap-store", title: "2 · Store" }] }] } as unknown as AnnotatedTree;
  const alsoOwned = { shop: ["shop-store"] };
  try {
    await mkdir(path.join(folder, "packages/shop/src"), { recursive: true });
    await mkdir(path.join(folder, "packages/shop-store/src"), { recursive: true });
    await writeFile(path.join(folder, "packages/shop/src/cart.ts"), "// Capability 1 · Cart.\nexport const cart = 1;\n");
    await writeFile(path.join(folder, "packages/shop-store/src/store.ts"), "export const store = 1;\n");
    await writeFile(path.join(folder, "packages/shop-store/src/store.test.ts"), 'import { store } from "./store.js";\ntest("2.1 a store", () => store);\ntest("shop-store 2.2 a store, named by its package", () => store);\n');
    const survey = await codeSurveyReader({ alsoOwned }).read(folder, plan);
    assert.deepEqual([...survey["story-shop"]!.files].sort((a, b) => a.path.localeCompare(b.path)), [
      { path: "../shop-store/src/store.ts", lines: 1, capability: "cap-store" },
      { path: "src/cart.ts", lines: 2, declared: 1, reachedBy: [] },
    ]);
    assert.deepEqual(survey["story-shop"]!.tests?.map((test) => [test.path, test.titles.map((title) => title.number)]), [["../shop-store/src/store.test.ts", ["2.1", "2.2"]]]);
    const owners = await capabilitiesOfFiles(folder, ["packages/shop-store/src/store.ts", "packages/shop-store/src/store.test.ts"], plan, { alsoOwned });
    assert.deepEqual([...owners], [
      ["packages/shop-store/src/store.test.ts", { capability: "cap-store", inferred: false }],
      ["packages/shop-store/src/store.ts", { capability: "cap-store", inferred: true }],
    ]);
    assert.deepEqual(await testedNumbers(folder, plan, "cap-store", { alsoOwned }), ["2.1", "2.2"]);
  } finally {
    await removeTemp(folder);
  }
});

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
