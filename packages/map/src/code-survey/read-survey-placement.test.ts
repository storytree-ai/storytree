import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import type { AnnotatedTree } from "./plan-health.js";

import { capabilitiesOfFiles, codeSurveyReader, placeFiles, testedNumbers } from "./read-survey.js";

test("8.17 a changed file is placed by its own declaration, a test file's by its titles' one number whatever other strings it passes to calls, else by the survey's inference, and a file outside every package or unreadable nowhere", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-owners-"));
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-cart", title: "4 · Cart" }] }] } as unknown as AnnotatedTree;
  try {
    const src = path.join(folder, "packages/shop/src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "cart.ts"), "export const cart = 1;\n");
    await writeFile(path.join(src, "capability.json"), JSON.stringify({ exceptions: { "cart.ts": "4 · Cart" } }));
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

test("8.17 a changed capability.json given its text before the change is placed by the entries the change touched, old value then new, the default line first; with no text before given it is placed by every entry, and a title no capability of the story has is dropped", async () => {
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-cart", title: "4 · Cart" }, { id: "cap-pay", title: "5 · Pay" }] }] } as unknown as AnnotatedTree;
  const json = "packages/shop/src/capability.json";
  const placed = async (now: object, before?: object | "new" | "throws") => {
    const owners = await capabilitiesOfFiles("/nowhere", [json], plan, {
      readText: () => JSON.stringify(now),
      survey: async () => ({}),
      ...(before === undefined ? {} : { readBase: () => (before === "throws" ? (() => { throw new Error("no such file"); })() : before === "new" ? undefined : JSON.stringify(before)) }),
    });
    return owners.get(json);
  };
  const entries = { "claim.ts": "3 · Claims", "cart.ts": "4 · Cart" };

  assert.deepEqual(await placed({ exceptions: entries }, { exceptions: { ...entries, "cart.ts": "5 · Pay" } }), { capability: "cap-pay", inferred: false, also: ["cap-cart"] }, "one exception's value changed: the old value's capability, then the new, not the unchanged entry's");
  assert.equal(await placed({ exceptions: entries }, { exceptions: entries }), undefined, "no entry changed: no capability");
  assert.deepEqual(await placed({ exceptions: entries }, { exceptions: { "claim.ts": "3 · Claims" } }), { capability: "cap-cart", inferred: false }, "an exception added: its capability alone");
  assert.deepEqual(await placed({ exceptions: { "claim.ts": "3 · Claims" } }, { exceptions: entries }), { capability: "cap-cart", inferred: false }, "an exception removed: its old capability alone");
  assert.deepEqual(await placed({ capability: "5 · Pay", exceptions: entries }, { capability: "4 · Cart", exceptions: entries }), { capability: "cap-cart", inferred: false, also: ["cap-pay"] }, "the default line changed: the old default then the new");
  assert.deepEqual(await placed({ capability: "5 · Pay", exceptions: entries }, { exceptions: entries }), { capability: "cap-pay", inferred: false }, "a default line added: its capability alone");
  assert.deepEqual(await placed({ exceptions: { ...entries, "cart.ts": "9 · Gone" } }, { exceptions: entries }), { capability: "cap-cart", inferred: false }, "a title no capability of the story has is dropped");

  const every = { capability: "cap-pay", inferred: false, also: ["cap-claims", "cap-cart"] };
  const whole = { capability: "5 · Pay", exceptions: entries };
  assert.deepEqual(await placed(whole), every, "no readBase: every entry's capability");
  assert.deepEqual(await placed(whole, "new"), every, "a file with no text before: every entry changed");
  assert.deepEqual(await placed(whole, "throws"), every, "a text before that cannot be read: every entry changed");
});

test("8.70 a file under plugins/<plugin>/ is placed in that plugin's story by the capability it declares, as a file under packages/<package>/ is in its story; a plugins/ file of no plugin story, a non-plugin story's name included, is placed nowhere", async () => {
  const plan = { arcs: [], stories: [
    { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-shop-tools", title: "2 · The read tools" }] },
    { id: "story-voice", title: "Talk to storytree by voice", plugin: "voice", capabilities: [{ id: "cap-listen", title: "1 · Listening" }, { id: "cap-read-tools", title: "2 · The read tools" }] },
  ] } as unknown as AnnotatedTree;
  const declaration = JSON.stringify({ exceptions: { "tools.ts": "2 · The read tools" } });
  const texts: Record<string, string> = {
    "plugins/voice/src/capability.json": declaration,
    "plugins/voice/src/tools.ts": "export const tools = 1;\n",
    "plugins/voice/src/tools.test.ts": 'import { tools } from "./tools.js";\ntest("2.1 the read tools", () => tools);\n',
    "plugins/voice/src/plain.ts": "export const plain = 1;\n",
    "plugins/voicemail/src/capability.json": declaration,
    "plugins/voicemail/src/tools.ts": "export const tools = 1;\n",
    "plugins/shop/src/capability.json": declaration,
    "plugins/shop/src/tools.ts": "export const tools = 1;\n",
    "plugins/other/src/capability.json": declaration,
    "plugins/other/src/tools.ts": "export const tools = 1;\n",
    "packages/shop/src/capability.json": declaration,
    "packages/shop/src/tools.ts": "export const tools = 1;\n",
  };
  const owners = await capabilitiesOfFiles("/nowhere", Object.keys(texts).filter((file) => !file.endsWith("capability.json")), plan, { readText: (file) => texts[file], survey: async () => ({}) });
  assert.deepEqual([...owners], [
    ["plugins/voice/src/tools.ts", { capability: "cap-read-tools", inferred: false }],
    ["plugins/voice/src/tools.test.ts", { capability: "cap-read-tools", inferred: false }],
    ["packages/shop/src/tools.ts", { capability: "cap-shop-tools", inferred: false }],
  ]);
});

test("8.75 a changed file under factory/plugins/<plugin>/ is placed in that plugin's story by its capability, declared or inferred by the survey, and one under factory/plugins/ of no plugin story is placed nowhere", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-factory-places-"));
  const voice = { id: "story-voice", title: "Talk to storytree by voice", plugin: "voice", capabilities: [{ id: "cap-listen", title: "1 · Listening" }, { id: "cap-hush", title: "2 · Hushing" }] };
  const shop = { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-shop-hush", title: "2 · Hushing" }] };
  const plan = { arcs: [], stories: [shop, voice] } as unknown as AnnotatedTree;
  const written = {
    "factory/plugins/voice/src/capability.json": JSON.stringify({ exceptions: { "new.ts": "2 · Hushing" } }),
    "factory/plugins/voice/src/listen.ts": "export const listen = 1;\n",
    "factory/plugins/voice/src/listen.test.ts": 'import { listen } from "./listen.js";\ntest("1.1 listens", () => listen);\n',
    "factory/plugins/voice/scripts/run.mjs": "console.log(1);\n",
    "factory/plugins/voicemail/src/listen.ts": "export const listen = 1;\n",
    "factory/plugins/shop/src/listen.ts": "export const listen = 1;\n",
  };
  try {
    for (const [file, text] of Object.entries(written)) {
      await mkdir(path.dirname(path.join(folder, file)), { recursive: true });
      await writeFile(path.join(folder, file), text);
    }
    const places = await placeFiles(folder, [
      "factory/plugins/voice/src/listen.ts",
      "factory/plugins/voice/src/listen.test.ts",
      "factory/plugins/voice/src/new.ts",
      "factory/plugins/voice/src/capability.json",
      "factory/plugins/voice/scripts/run.mjs",
      "factory/plugins/voicemail/src/listen.ts",
      "factory/plugins/shop/src/listen.ts",
    ], plan);
    const held = (file: string) => ({ file, path: file, story: { id: voice.id, title: voice.title }, package: "factory/plugins/voice" });
    assert.deepEqual(places, [
      { ...held("factory/plugins/voice/src/listen.ts"), capability: "cap-listen", inferred: true },
      { ...held("factory/plugins/voice/src/listen.test.ts"), capability: "cap-listen", inferred: false },
      { ...held("factory/plugins/voice/src/new.ts"), capability: "cap-hush", inferred: false },
      { ...held("factory/plugins/voice/src/capability.json"), capability: "cap-hush", inferred: false },
      held("factory/plugins/voice/scripts/run.mjs"),
      { file: "factory/plugins/voicemail/src/listen.ts", path: "factory/plugins/voicemail/src/listen.ts" },
      { file: "factory/plugins/shop/src/listen.ts", path: "factory/plugins/shop/src/listen.ts" },
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.15 a changed file opening with a \"Capability N · title\" header and covered by no capability.json is not placed by it: the survey's inference places it, or nowhere", async () => {
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-cart", title: "4 · Cart" }] }] } as unknown as AnnotatedTree;
  const texts: Record<string, string> = {
    "packages/shop/src/block.ts": "/**\n * Capability 4 · Cart.\n */\nexport const block = 1;\n",
    "packages/shop/src/line.ts": "#!/usr/bin/env node\n// Capability 4 · Cart\nexport const line = 1;\n",
    "packages/shop/src/lone.ts": "// Capability 4 · Cart\nexport const lone = 1;\n",
  };
  const owners = await capabilitiesOfFiles("/nowhere", Object.keys(texts), plan, {
    readText: (file) => texts[file],
    survey: async () => ({ "story-shop": { files: ["src/block.ts", "src/line.ts"].map((path) => ({ path, lines: 1, capability: "cap-claims" })) } }) as never,
  });
  assert.deepEqual([...owners], [
    ["packages/shop/src/block.ts", { capability: "cap-claims", inferred: true }],
    ["packages/shop/src/line.ts", { capability: "cap-claims", inferred: true }],
  ]);
});

test("8.59 a file whose statements are only re-exports is placed in no capability, whatever its capability.json declares, while a file with any other statement keeps its capability", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-barrels-"));
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-claims", title: "3 · Claims" }, { id: "cap-cart", title: "4 · Cart" }] }] } as unknown as AnnotatedTree;
  try {
    const src = path.join(folder, "packages/shop/src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "capability.json"), JSON.stringify({ capability: "4 · Cart" }));
    await writeFile(path.join(src, "index.ts"), [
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
    await writeFile(path.join(src, "mixed.ts"), 'export { cart } from "./cart.js";\nexport const total = 1;\n');
    await writeFile(path.join(src, "local.ts"), 'import { cart } from "./cart.js";\nexport { cart };\n');
    await writeFile(path.join(src, "notes.ts"), '/// <reference path="./assets.d.ts" />\n');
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

test("8.38 each path given is placed in its checkout: its story and package, the desktop app's apps/desktop too, a file the survey does not read included, its capability when it declares one, a path not yet written included, and a path in no story's package nowhere", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-places-"));
  const shop = { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "4 · Cart" }] };
  const app = { id: "story_a93c6fb1a257", title: "Desktop app", capabilities: [{ id: "cap-packaged", title: "2 · Packaged app" }] };
  const plan = { arcs: [], stories: [shop, app] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/shop/src"), { recursive: true });
    await mkdir(path.join(folder, "packages/shop/scripts"), { recursive: true });
    await mkdir(path.join(folder, "apps/desktop"), { recursive: true });
    await writeFile(path.join(folder, "packages/shop/src/cart.ts"), "export const cart = 1;\n");
    await writeFile(path.join(folder, "packages/shop/src/capability.json"), JSON.stringify({ capability: "4 · Cart" }));
    await writeFile(path.join(folder, "packages/shop/scripts/run.mjs"), "console.log(1);\n");
    await writeFile(path.join(folder, "apps/desktop/packaged-app.mjs"), "export {};\n");
    const cart = path.join(folder, "packages/shop/src/cart.ts");
    const places = await placeFiles(folder, [cart, "packages/shop/scripts/run.mjs", "apps/desktop/packaged-app.mjs", "packages/shop/src/new.ts", "README.md"], plan, { survey: async () => ({}) });
    const story = (one: { id: string; title: string }) => ({ id: one.id, title: one.title });
    assert.deepEqual(places, [
      { file: cart, path: "packages/shop/src/cart.ts", story: story(shop), package: "packages/shop", capability: "cap-cart", inferred: false },
      { file: "packages/shop/scripts/run.mjs", path: "packages/shop/scripts/run.mjs", story: story(shop), package: "packages/shop" },
      { file: "apps/desktop/packaged-app.mjs", path: "apps/desktop/packaged-app.mjs", story: story(app), package: "apps/desktop" },
      { file: "packages/shop/src/new.ts", path: "packages/shop/src/new.ts", story: story(shop), package: "packages/shop", capability: "cap-cart", inferred: false },
      { file: "README.md", path: "README.md" },
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.38 a path not yet written under a story package's src is placed by its nearest capability.json: the exception naming it, else the folder's capability", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-unwritten-"));
  const shop = { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "4 · Cart" }, { id: "cap-refunds", title: "2 · Refunds" }] };
  const plan = { arcs: [], stories: [shop] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/shop/src/cart"), { recursive: true });
    await writeFile(path.join(folder, "packages/shop/src/cart/capability.json"), JSON.stringify({ capability: "4 · Cart", exceptions: { "refund.ts": "2 · Refunds" } }));
    const story = { id: shop.id, title: shop.title };
    const places = await placeFiles(folder, ["packages/shop/src/cart/refund.ts", "packages/shop/src/cart/total.ts"], plan, { survey: async () => ({}) });
    assert.deepEqual(places, [
      { file: "packages/shop/src/cart/refund.ts", path: "packages/shop/src/cart/refund.ts", story, package: "packages/shop", capability: "cap-refunds", inferred: false },
      { file: "packages/shop/src/cart/total.ts", path: "packages/shop/src/cart/total.ts", story, package: "packages/shop", capability: "cap-cart", inferred: false },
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
    await writeFile(path.join(folder, "packages/shop/src/cart.ts"), "export const cart = 1;\n");
    await writeFile(path.join(folder, "packages/shop/src/capability.json"), JSON.stringify({ capability: "4 · Cart" }));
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
      { file: made, path: "packages/shop/src/new.ts", story, package: "packages/shop", capability: "cap-cart", inferred: false },
      { file: "packages/shop/src/cart.ts", path: "packages/shop/src/cart.ts", story, package: "packages/shop", capability: "cap-cart", inferred: false },
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.38 a capability.json is placed on its capability and carries each other capability its exceptions name as also, in order, and a file that names no other carries none", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-also-"));
  const shop = { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "4 · Cart" }, { id: "cap-refunds", title: "2 · Refunds" }, { id: "cap-tax", title: "3 · Tax" }] };
  const plan = { arcs: [], stories: [shop] } as unknown as AnnotatedTree;
  try {
    await mkdir(path.join(folder, "packages/shop/src/cart"), { recursive: true });
    await mkdir(path.join(folder, "packages/shop/src/tax"), { recursive: true });
    await writeFile(path.join(folder, "packages/shop/src/cart/capability.json"), JSON.stringify({ capability: "4 · Cart", exceptions: { "deploy.sh": "2 · Refunds", "rates.ts": "3 · Tax", "again.ts": "2 · Refunds" } }));
    await writeFile(path.join(folder, "packages/shop/src/tax/capability.json"), JSON.stringify({ capability: "3 · Tax" }));
    const wide = "packages/shop/src/cart/capability.json";
    const plain = "packages/shop/src/tax/capability.json";
    const places = await placeFiles(folder, [wide, plain], plan, { survey: async () => ({}) });
    const story = { id: shop.id, title: shop.title };
    assert.deepEqual(places, [
      { file: wide, path: wide, story, package: "packages/shop", capability: "cap-cart", inferred: false, also: ["cap-refunds", "cap-tax"] },
      { file: plain, path: plain, story, package: "packages/shop", capability: "cap-tax", inferred: false },
    ]);
  } finally {
    await removeTemp(folder);
  }
});

test("8.29 a declaration whose title is not the title of its number's capability in the file's story, a capability.json's capability or exception carried from another story, declares nothing: the file is placed by inference, or nowhere; a title that is its capability's declares", async () => {
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-settings", title: "2 · Settings" }, { id: "cap-caller", title: "3 · The caller" }] }] } as unknown as AnnotatedTree;
  const texts: Record<string, string> = {
    "packages/shop/src/capability.json": JSON.stringify({ exceptions: { "caller.ts": "2 · Agent activity log: who called", "settings.ts": "2 · settings, read and written" } }),
    "packages/shop/src/caller.ts": "export const caller = 1;\n",
    "packages/shop/src/settings.ts": "export const settings = 1;\n",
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
    await writeFile(path.join(folder, "packages/shop/src/cart.ts"), "export const cart = 1;\n");
    await writeFile(path.join(folder, "packages/shop/src/capability.json"), JSON.stringify({ capability: "1 · Cart" }));
    await writeFile(path.join(folder, "packages/shop-store/src/store.ts"), "export const store = 1;\n");
    await writeFile(path.join(folder, "packages/shop-store/src/store.test.ts"), 'import { store } from "./store.js";\ntest("2.1 a store", () => store);\ntest("shop-store 2.2 a store, named by its package", () => store);\n');
    const survey = await codeSurveyReader({ alsoOwned }).read(folder, plan);
    assert.deepEqual([...survey["story-shop"]!.files].sort((a, b) => a.path.localeCompare(b.path)), [
      { path: "../shop-store/src/store.ts", lines: 1, capability: "cap-store" },
      { path: "src/cart.ts", lines: 1, declared: 1, declaredIn: "src/capability.json", reachedBy: [] },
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

test("8.81 · a type file no capability.json names is placed by the exception naming its module, X.d.mts by X.mjs and X.d.ts by X.js, in any capability.json at or above it; one named itself keeps its own, and one whose module no exception names keeps its folder's capability", async () => {
  const plan = { arcs: [], stories: [{ id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "1 · Cart" }, { id: "cap-refunds", title: "2 · Refunds" }, { id: "cap-tax", title: "3 · Tax" }, { id: "cap-pay", title: "4 · Pay" }] }] } as unknown as AnnotatedTree;
  const declarations: Record<string, string> = {
    "packages/shop/src/capability.json": JSON.stringify({ capability: "1 · Cart", exceptions: { "wakes.mjs": "2 · Refunds", "scope.js": "3 · Tax", "own.mjs": "2 · Refunds", "own.d.mts": "3 · Tax", "cli/above.mjs": "2 · Refunds", "cli/near.d.mts": "3 · Tax", "other.js": "2 · Refunds", "plain.mjs": "2 · Refunds", "cli/deep.mjs": "3 · Tax" } }),
    "packages/shop/src/cli/capability.json": JSON.stringify({ capability: "4 · Pay", exceptions: { "near.mjs": "2 · Refunds", "deep.mjs": "2 · Refunds" } }),
  };
  const typeFiles = [
    "packages/shop/src/wakes.d.mts",
    "packages/shop/src/scope.d.ts",
    "packages/shop/src/cli/above.d.mts",
    "packages/shop/src/cli/deep.d.mts",
    "packages/shop/src/own.d.mts",
    "packages/shop/src/cli/near.d.mts",
    "packages/shop/src/cli/lone.d.mts",
    "packages/shop/src/cli/wakes.d.mts",
    "packages/shop/src/other.d.mts",
    "packages/shop/src/plain.d.ts",
  ];
  const owners = await capabilitiesOfFiles("/nowhere", typeFiles, plan, {
    readText: (file) => declarations[file] ?? (typeFiles.includes(file) ? "export declare const value: number;\n" : undefined),
    survey: async () => ({}),
  });
  assert.deepEqual([...owners], [
    ["packages/shop/src/wakes.d.mts", { capability: "cap-refunds", inferred: false }],
    ["packages/shop/src/scope.d.ts", { capability: "cap-tax", inferred: false }],
    ["packages/shop/src/cli/above.d.mts", { capability: "cap-refunds", inferred: false }],
    ["packages/shop/src/cli/deep.d.mts", { capability: "cap-refunds", inferred: false }],
    ["packages/shop/src/own.d.mts", { capability: "cap-tax", inferred: false }],
    ["packages/shop/src/cli/near.d.mts", { capability: "cap-tax", inferred: false }],
    ["packages/shop/src/cli/lone.d.mts", { capability: "cap-pay", inferred: false }],
    ["packages/shop/src/cli/wakes.d.mts", { capability: "cap-pay", inferred: false }],
    ["packages/shop/src/other.d.mts", { capability: "cap-cart", inferred: false }],
    ["packages/shop/src/plain.d.ts", { capability: "cap-cart", inferred: false }],
  ]);
});

test("8.82 asked to place from the top of the checkout, a relative path is placed against the top of the folder's checkout wherever below it the folder stands; not asked, it is placed against the folder", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "code-survey-from-top-"));
  const shop = { id: "story-shop", title: "Shop", capabilities: [{ id: "cap-cart", title: "4 · Cart" }] };
  const plan = { arcs: [], stories: [shop] } as unknown as AnnotatedTree;
  try {
    execFileSync("git", ["init", "-q"], { cwd: folder });
    const src = path.join(folder, "packages/shop/src");
    const notes = path.join(folder, "docs/notes");
    await mkdir(src, { recursive: true });
    await mkdir(notes, { recursive: true });
    await writeFile(path.join(src, "cart.ts"), "export const cart = 1;\n");
    await writeFile(path.join(src, "capability.json"), JSON.stringify({ capability: "4 · Cart" }));
    const file = "packages/shop/src/cart.ts";
    const held = { story: { id: shop.id, title: shop.title }, package: "packages/shop", capability: "cap-cart", inferred: false };
    const survey = async () => ({});

    for (const from of [folder, src, notes]) {
      assert.deepEqual(await placeFiles(from, [file], plan, { survey, from: "top" }), [{ file, path: file, ...held }], `from the top, asked in ${path.relative(folder, from) || "the top"}`);
    }
    assert.deepEqual(await placeFiles(notes, [file], plan, { survey }), [{ file, path: `docs/notes/${file}` }], "not asked, against the folder");
    assert.deepEqual(await placeFiles(src, ["cart.ts"], plan, { survey }), [{ file: "cart.ts", path: file, ...held }], "not asked, a path relative to the folder is found there");
  } finally {
    await removeTemp(folder);
  }
});
