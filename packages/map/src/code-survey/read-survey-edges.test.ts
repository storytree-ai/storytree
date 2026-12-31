import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { StorySurvey } from "@storytree/library";
import type { AnnotatedTree } from "./plan-health.js";

import { codeSurveyReader } from "./read-survey.js";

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
        "src/tax/capability.json": JSON.stringify({ exceptions: { "types.ts": "3 · Tax" } }),
        "src/tax/types.ts": "export type Rate = number;\n",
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
