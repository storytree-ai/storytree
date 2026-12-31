import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { setFactory } from "@storytree/project-and-caller";

import { checkFactoryTypes, factoryTypesFor } from "./factory-types.mjs";
import { changedIn } from "./owner-applies.mjs";
import { checkout, gate, removeTemp, storytree } from "./testing.mjs";

const TSCONFIG = JSON.stringify({ compilerOptions: { module: "nodenext", moduleResolution: "nodenext", target: "es2022", strict: true, noEmit: true, types: [], skipLibCheck: true }, include: ["src"] });
const widget = (exports) => JSON.stringify({ name: "@storytree/widget", type: "module", exports });

function put(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function fixture(t, { linked, branch, plugins }) {
  const other = mkdtempSync(path.join(tmpdir(), "factory-types-linked-"));
  const factory = mkdtempSync(path.join(tmpdir(), "factory-types-factory-"));
  t.after(() => removeTemp(other));
  t.after(() => removeTemp(factory));
  for (const [file, text] of Object.entries(linked)) put(other, file, text);
  const { root } = checkout(t, branch);
  symlinkSync(other, path.join(factory, "storytree"), "junction");
  for (const [name, { files, typechecked = true }] of Object.entries(plugins)) {
    put(factory, `plugins/${name}/package.json`, JSON.stringify({ name, type: "module" }));
    if (typechecked) put(factory, `plugins/${name}/tsconfig.json`, TSCONFIG);
    for (const [file, text] of Object.entries(files)) put(factory, `plugins/${name}/${file}`, text);
    mkdirSync(path.join(factory, `plugins/${name}/node_modules/@storytree`), { recursive: true });
    symlinkSync(path.join(other, "packages/widget"), path.join(factory, `plugins/${name}/node_modules/@storytree/widget`), "junction");
  }
  return { root, factory };
}

async function run(root, factory) {
  const said = { log: [], error: [] };
  const code = await checkFactoryTypes(root, factory, { log: (line) => said.log.push(String(line)), error: (line) => said.error.push(String(line)) });
  return { code, log: said.log.join("\n"), error: said.error.join("\n") };
}

const ROOT_EXPORT = { ".": "./src/index.ts" };
const MAKE_WITH_B = "export const make = (input: { a: string; b: number }): string => input.a + input.b;\n";
const MAKE_WITHOUT_B = "export const make = (input: { a: string }): string => input.a;\n";

test("7.25 · a type error the branch's storytree brings, which the plugin does not have against the storytree it links, fails the check naming the plugin, file, line and message", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITHOUT_B },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const out = make({ a: "x", b: 1 });\n' } } },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/use\.ts:3/);
  assert.match(verdict.error, /TS2353/);
  assert.match(verdict.error, /'b'/);
});

test("7.25 · a factory folder reached through a symlink still has a type error the branch brings named by its path within the plugin, and one the plugin already has printed by that path without failing on it", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITHOUT_B },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const out = make({ a: "x", b: 1 });\nexport const old: number = "s";\n' } } },
  });
  const elsewhere = mkdtempSync(path.join(tmpdir(), "factory-types-link-"));
  t.after(() => removeTemp(elsewhere));
  const link = path.join(elsewhere, "factory");
  symlinkSync(factory, link, "junction");
  const verdict = await run(root, link);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /^ {2}demo: src\/use\.ts:3:\d+ TS2353 .*'b'/m);
  assert.match(verdict.log, /^demo: src\/use\.ts:4:\d+ TS2322 /m);
  assert.doesNotMatch(verdict.error, /TS2322/);
});

test("7.25 · a type error the plugin has against both the linked and the branch's storytree is printed and does not fail the check", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const bad: number = make({ a: "x", b: 1 });\n' } } },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
  assert.match(verdict.log, /demo/);
  assert.match(verdict.log, /src\/use\.ts:3/);
  assert.match(verdict.log, /TS2322/);
});

test("7.25 · an error with the code of one the plugin already has, on another line, is a new error and fails the check naming its line only", async (t) => {
  const linked = widget(ROOT_EXPORT);
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": linked, "packages/widget/src/index.ts": "export const make = (): number => 1;\n" },
    branch: { "packages/widget/package.json": linked, "packages/widget/src/index.ts": 'export const make = (): string => "1";\n' },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const old: number = "s";\nexport const fresh: number = make();\n' } } },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /src\/use\.ts:4/);
  assert.doesNotMatch(verdict.error, /src\/use\.ts:3/);
  assert.match(verdict.log, /src\/use\.ts:3/);
});

test("7.25 · a type error the plugin has against the storytree it links and the branch's storytree removes passes the check", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITHOUT_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const out = make({ a: "x", b: 1 });\n' } } },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
});

test("7.25 · a plugin with no type errors passes the check with nothing printed as an error", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const out: string = make({ a: "x", b: 1 });\n' } } },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
});

test("7.25 · each typechecked plugin is checked and named, and a plugin holding no tsconfig.json is left alone", async (t) => {
  const use = 'import { make } from "@storytree/widget";\n\nexport const out = make({ a: "x", b: 1 });\n';
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITHOUT_B },
    plugins: {
      alpha: { files: { "src/use.ts": use } },
      beta: { files: { "src/use.ts": use } },
      plain: { files: { "src/use.ts": use }, typechecked: false },
    },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /alpha/);
  assert.match(verdict.error, /beta/);
  assert.doesNotMatch(verdict.error + verdict.log, /plain/);

  const { root: clean, factory: only } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITHOUT_B },
    plugins: { plain: { files: { "src/use.ts": use }, typechecked: false } },
  });
  const none = await run(clean, only);
  assert.equal(none.code, 0, none.log + none.error);
  assert.equal(none.error, "");
});

test("7.25 · every export of a branch package is mapped, so an error through a subpath export is found", async (t) => {
  const exports = { ".": "./src/index.ts", "./extra": "./src/extra.ts" };
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(exports), "packages/widget/src/index.ts": MAKE_WITH_B, "packages/widget/src/extra.ts": "export const extra = (n: number): number => n;\n" },
    branch: { "packages/widget/package.json": widget(exports), "packages/widget/src/index.ts": MAKE_WITH_B, "packages/widget/src/extra.ts": "export const extra = (n: string): number => n.length;\n" },
    plugins: { demo: { files: { "src/use.ts": 'import { extra } from "@storytree/widget/extra";\n\nexport const out = extra(2);\n' } } },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /src\/use\.ts:3/);
  assert.match(verdict.error, /TS2345/);
});

test("7.25 · a folder under packages/ with no readable package.json is passed over, and the branch's other packages are still checked", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: {
      "packages/widget/package.json": widget(ROOT_EXPORT),
      "packages/widget/src/index.ts": MAKE_WITHOUT_B,
      "packages/gone/node_modules/left.txt": "a removed package leaves only this\n",
      "packages/broken/package.json": "{ not json",
    },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const out = make({ a: "x", b: 1 });\n' } } },
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /src\/use\.ts:3/);
  assert.match(verdict.error, /TS2353/);
});

test("7.25 · a compiler that could not run is printed as 'tsc did not run' with its own message and fails the check, never read as a clean typecheck", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    plugins: { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const out: string = make({ a: "x", b: 1 });\n' } } },
  });
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--no-such-node-flag";
  let verdict;
  try {
    verdict = await run(root, factory);
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
  }
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.log, /demo: tsc did not run: .*no-such-node-flag/);
  assert.match(verdict.error, /demo: tsc did not run: .*no-such-node-flag/);
});

test("7.25 · the temporary tsconfig folder each plugin's branch typecheck makes is removed afterwards", async (t) => {
  const use = 'import { make } from "@storytree/widget";\n\nexport const out = make({ a: "x", b: 1 });\n';
  const { root, factory } = fixture(t, {
    linked: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITH_B },
    branch: { "packages/widget/package.json": widget(ROOT_EXPORT), "packages/widget/src/index.ts": MAKE_WITHOUT_B },
    plugins: { demo: { files: { "src/use.ts": use } } },
  });
  const scratch = mkdtempSync(path.join(tmpdir(), "factory-types-scratch-"));
  t.after(() => removeTemp(scratch));
  const saved = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = scratch;
  let verdict;
  try {
    verdict = await run(root, factory);
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.deepEqual(readdirSync(scratch), []);
});

test("7.25 · the check runs when the branch changes a file under packages/, and is NOT RUN with its reason otherwise or run conservatively when Git cannot say", async (t) => {
  const { root, write } = checkout(t, { "packages/widget/src/index.ts": MAKE_WITH_B, "plugins/micks-dev-loop/src/x.mjs": "export {};\n" });
  const changed = await changedIn(storytree);

  write("plugins/micks-dev-loop/src/x.mjs", "export const y = 1;\n");
  const outside = factoryTypesFor(root, changed);
  assert.equal(outside.run, false);
  assert.match(outside.reason, /packages\//);

  write("packages/widget/src/index.ts", MAKE_WITHOUT_B);
  const inside = factoryTypesFor(root, changed);
  assert.equal(inside.run, true);
  assert.equal(typeof inside.reason, "string");
  assert.notEqual(inside.reason, "");

  const unreadable = factoryTypesFor(root, () => {
    throw new Error("no git");
  });
  assert.equal(unreadable.run, true, "Git that cannot say is checked, not passed");
  assert.match(unreadable.reason, /conservatively/);
});

test("7.25 · the gate runs check:factory-types on a branch changing a file under packages/, and leaves it NOT RUN with its reason otherwise", async (t) => {
  const { root, write } = checkout(t, { "packages/widget/src/index.ts": MAKE_WITH_B, "plugins/micks-dev-loop/src/x.mjs": "export {};\n" });
  const runStep = (step) => (step === "check:factory-types" ? 1 : 0);
  const factory = mkdtempSync(path.join(tmpdir(), "factory-types-gate-"));
  t.after(() => removeTemp(factory));
  put(factory, "plugins/demo/package.json", JSON.stringify({ name: "demo", type: "module" }));
  const before = process.env.STORYTREE_FACTORY;
  t.after(() => {
    if (before === undefined) delete process.env.STORYTREE_FACTORY;
    else process.env.STORYTREE_FACTORY = before;
  });
  process.env.STORYTREE_FACTORY = factory;

  write("plugins/micks-dev-loop/src/x.mjs", "export const y = 1;\n");
  const outside = await gate(root, runStep);
  assert.equal(outside.code, 0);
  assert.ok(!outside.calls.includes("check:factory-types"));
  assert.match(outside.table, /NOT RUN\s+check:factory-types\s+\S.*packages\//);

  write("packages/widget/src/index.ts", MAKE_WITHOUT_B);
  const inside = await gate(root, runStep);
  assert.equal(inside.code, 1);
  assert.ok(inside.calls.includes("check:factory-types"));
  assert.match(inside.table, /FAIL\s+check:factory-types/);
});

for (const [runtime, declaration] of [["mjs", "d.mts"], ["js", "d.ts"]]) {
  const manifest = widget({ ".": `./src/index.${runtime}` });
  const code = { "packages/widget/package.json": manifest, [`packages/widget/src/index.${runtime}`]: "export const make = (input) => input.a;\n" };
  const typed = (input) => ({ ...code, [`packages/widget/src/index.${declaration}`]: `export declare const make: (input: ${input}) => string;\n` });
  const WITH_B = "{ a: string; b: number }";
  const plugins = { demo: { files: { "src/use.ts": 'import { make } from "@storytree/widget";\n\nexport const out: string = make({ a: "x", b: 1 });\n' } } };

  test(`7.25 · a plugin importing a branch package's .${runtime} export typed by a .${declaration} beside it passes the check, and fails it with the error a change to that .${declaration} brings`, async (t) => {
    const same = fixture(t, { linked: typed(WITH_B), branch: typed(WITH_B), plugins });
    const clean = await run(same.root, same.factory);
    assert.equal(clean.code, 0, clean.log + clean.error);
    assert.equal(clean.error, "");

    const changed = fixture(t, { linked: typed(WITH_B), branch: typed("{ a: string }"), plugins });
    const broken = await run(changed.root, changed.factory);
    assert.equal(broken.code, 1, broken.log + broken.error);
    assert.match(broken.error, /demo: src\/use\.ts:3:\d+ TS2353 .*'b'/);
    assert.doesNotMatch(broken.error, /TS7016/);
  });

  test(`7.25 · a branch that removes the .${declaration} beside a .${runtime} export, which the linked storytree has, fails the check naming the plugin, file, line and TS7016`, async (t) => {
    const { root, factory } = fixture(t, { linked: typed(WITH_B), branch: code, plugins });
    const verdict = await run(root, factory);
    assert.equal(verdict.code, 1, verdict.log + verdict.error);
    assert.match(verdict.error, /demo: src\/use\.ts:1:\d+ TS7016 /);
  });
}

const MJS_ROOT = { ".": "./src/index.mjs" };
const NO_NAMES = "export {};\n";
const mjsWidget = (index, extra = {}) => ({ "packages/widget/package.json": widget(MJS_ROOT), "packages/widget/src/index.mjs": index, "packages/widget/src/index.d.mts": NO_NAMES, ...extra });
const MAKE_MJS = "export const make = () => 1;\nexport const keep = () => 2;\n";
const MAKE_RENAMED_MJS = "export const MAKE = () => 1;\nexport const keep = () => 2;\n";
const plain = (files) => ({ demo: { files, typechecked: false } });

test("7.26 · a plain .mjs file of a plugin with no tsconfig.json importing a name the branch's package no longer exports, which the linked one does, fails the check naming the plugin, file, line and name", async (t) => {
  const { root, factory } = fixture(t, {
    linked: mjsWidget(MAKE_MJS),
    branch: mjsWidget(MAKE_RENAMED_MJS),
    plugins: plain({ "src/x.mjs": 'import { make, keep } from "@storytree/widget";\n\nexport const out = [make(), keep()];\n' }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/x\.mjs:1\b/);
  assert.match(verdict.error, /\bmake\b/);
  assert.doesNotMatch(verdict.error, /\bkeep\b/);
});

test("7.26 · a plain .mjs file re-exporting a name the branch's package no longer exports, which the linked one does and its .d.mts never declared, fails the check naming the plugin, file, line and name", async (t) => {
  const { root, factory } = fixture(t, {
    linked: mjsWidget(MAKE_MJS),
    branch: mjsWidget(MAKE_RENAMED_MJS),
    plugins: plain({ "src/policy.mjs": 'export const lead = 1;\n\nexport { make } from "@storytree/widget";\n' }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/policy\.mjs:3\b/);
  assert.match(verdict.error, /\bmake\b/);
});

test("7.26 · a name the branch's package still exports through an export * chain is found, so the check does not fail", async (t) => {
  const { root, factory } = fixture(t, {
    linked: mjsWidget(MAKE_MJS),
    branch: mjsWidget('export * from "./inner.mjs";\n', { "packages/widget/src/inner.mjs": MAKE_MJS }),
    plugins: plain({ "src/x.mjs": 'import { make } from "@storytree/widget";\n\nexport const out = make();\n' }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
});

test("7.26 · a name the branch's package no longer exports through an export * chain, which the linked one does, fails the check naming the plugin, file, line and name", async (t) => {
  const { root, factory } = fixture(t, {
    linked: mjsWidget(MAKE_MJS),
    branch: mjsWidget('export * from "./inner.mjs";\n', { "packages/widget/src/inner.mjs": MAKE_RENAMED_MJS }),
    plugins: plain({ "src/x.mjs": 'import { make } from "@storytree/widget";\n\nexport const out = make();\n' }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/x\.mjs:1\b/);
  assert.match(verdict.error, /\bmake\b/);
});

test("7.26 · a name neither the linked nor the branch's package exports is printed with its plugin, file and line and does not fail the check", async (t) => {
  const { root, factory } = fixture(t, {
    linked: mjsWidget(MAKE_MJS),
    branch: mjsWidget(MAKE_MJS),
    plugins: plain({ "src/x.mjs": 'import { nowhere } from "@storytree/widget";\n\nexport const out = nowhere;\n' }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
  assert.match(verdict.log, /demo/);
  assert.match(verdict.log, /src\/x\.mjs:1\b/);
  assert.match(verdict.log, /\bnowhere\b/);
});

test("7.26 · a relative import through the factory's storytree link of a file the branch's copy no longer exports the name from fails the check naming the plugin, file, line and name", async (t) => {
  const { root, factory } = fixture(t, {
    linked: mjsWidget(MAKE_MJS),
    branch: mjsWidget(MAKE_RENAMED_MJS),
    plugins: plain({ "src/x.mjs": 'import { make } from "../../../storytree/packages/widget/src/index.mjs";\n\nexport const out = make();\n' }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/x\.mjs:1\b/);
  assert.match(verdict.error, /\bmake\b/);
});

test("7.26 · plain .mjs files whose imported and re-exported names the branch still exports pass the check with nothing printed as an error", async (t) => {
  const { root, factory } = fixture(t, {
    linked: mjsWidget(MAKE_MJS),
    branch: mjsWidget(MAKE_MJS),
    plugins: plain({
      "src/x.mjs": 'import { make } from "@storytree/widget";\nimport { keep } from "../../../storytree/packages/widget/src/index.mjs";\n\nexport const out = [make(), keep()];\n',
      "src/policy.mjs": 'export { make } from "@storytree/widget";\n',
    }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
});

const pkg = (name, { dependencies = {}, exports = { ".": "./src/index.mjs" } } = {}) => JSON.stringify({ name, type: "module", dependencies, exports });
const rootOf = (dependencies) => JSON.stringify({ name: "storytree", private: true, dependencies });
const reachOf = (...calls) => `const checkout = process.cwd();\n\n${calls.join("\n")}\n`;

test("7.28 · a reach() call for an export the branch's package no longer has, which the linked storytree's package has, fails the check naming the plugin, file, line, specifier and reason, and not a reach() call that still resolves", async (t) => {
  const { root, factory } = fixture(t, {
    linked: { "package.json": rootOf({ "@storytree/widget": "workspace:*" }), "packages/widget/package.json": pkg("@storytree/widget", { exports: { ".": "./src/index.mjs", "./actions": "./src/actions.mjs" } }) },
    branch: { "package.json": rootOf({ "@storytree/widget": "workspace:*" }), "packages/widget/package.json": pkg("@storytree/widget") },
    plugins: plain({ "src/x.mjs": reachOf('await reach(checkout, "@storytree/widget/actions");', 'await reach(checkout, "@storytree/widget");') }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/x\.mjs:3\b/);
  assert.match(verdict.error, /@storytree\/widget\/actions/);
  assert.match(verdict.error, /\.\/actions/);
  assert.doesNotMatch(verdict.error, /src\/x\.mjs:4\b/);
  assert.match(verdict.error, /reach of @storytree\/widget\/actions: /);
  assert.doesNotMatch(verdict.error, /through/);
});

test("7.28 · a reach() call through a hop whose package no longer depends on the next, which it does in the linked storytree, fails the check naming the plugin, file, line, specifier and hop", async (t) => {
  const { root, factory } = fixture(t, {
    linked: {
      "package.json": rootOf({ "@storytree/y": "workspace:*" }),
      "packages/y/package.json": pkg("@storytree/y", { dependencies: { "@storytree/x": "workspace:*" } }),
      "packages/x/package.json": pkg("@storytree/x"),
    },
    branch: {
      "package.json": rootOf({ "@storytree/y": "workspace:*" }),
      "packages/y/package.json": pkg("@storytree/y"),
      "packages/x/package.json": pkg("@storytree/x"),
    },
    plugins: plain({ "src/x.mjs": reachOf('await reach(checkout, "@storytree/x", ["@storytree/y"]);') }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/x\.mjs:3\b/);
  assert.match(verdict.error, /@storytree\/x/);
  assert.match(verdict.error, /@storytree\/y/);
  assert.match(verdict.error, /depend/);
  assert.match(verdict.error, /reach of @storytree\/x through @storytree\/y: /);
});

test("7.28 · a reach() call that neither the linked storytree nor the branch's checkout resolves is printed with its plugin, file, line and specifier and does not fail the check", async (t) => {
  const files = { "package.json": rootOf({ "@storytree/widget": "workspace:*" }), "packages/widget/package.json": pkg("@storytree/widget") };
  const { root, factory } = fixture(t, {
    linked: files,
    branch: files,
    plugins: plain({ "src/x.mjs": reachOf('await reach(checkout, "@storytree/widget/nowhere");') }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
  assert.match(verdict.log, /demo/);
  assert.match(verdict.log, /src\/x\.mjs:3\b/);
  assert.match(verdict.log, /@storytree\/widget\/nowhere/);
});

const ACTIONS = { ".": "./src/index.mjs", "./actions": "./src/actions.mjs" };
const withActions = (actions, extra = {}) => ({ "package.json": rootOf({ "@storytree/widget": "workspace:*" }), "packages/widget/package.json": pkg("@storytree/widget", { exports: ACTIONS }), "packages/widget/src/index.mjs": NO_NAMES, "packages/widget/src/actions.mjs": actions, ...extra });
const REACH_ACTIONS = 'await reach(checkout, "@storytree/widget/actions");';

test("7.33 · escape_0d2a7f536cdc · a name destructured from a reach() call that the branch's module no longer exports, which the linked storytree's module does, fails the check naming the plugin, file, line, name and specifier, and not a name the module still exports", async (t) => {
  const { root, factory } = fixture(t, {
    linked: withActions("export const gone = 1;\nexport const kept = 2;\n"),
    branch: withActions("export const kept = 2;\n"),
    plugins: plain({ "src/x.mjs": reachOf(`const { gone, kept } = ${REACH_ACTIONS}`) }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /demo/);
  assert.match(verdict.error, /src\/x\.mjs:3\b/);
  assert.match(verdict.error, /\bgone\b/);
  assert.match(verdict.error, /@storytree\/widget\/actions/);
  assert.doesNotMatch(verdict.error, /\bkept\b/);
});

test("7.33 · escape_0d2a7f536cdc · a name destructured from a reach() call that neither the branch's module nor the linked storytree's exports is printed naming the plugin, file, line, name and specifier and does not fail the check", async (t) => {
  const { root, factory } = fixture(t, {
    linked: withActions("export const kept = 2;\n"),
    branch: withActions("export const kept = 2;\n"),
    plugins: plain({ "src/x.mjs": reachOf(`const { gone } = ${REACH_ACTIONS}`) }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 0, verdict.log + verdict.error);
  assert.equal(verdict.error, "");
  assert.match(verdict.log, /demo/);
  assert.match(verdict.log, /src\/x\.mjs:3\b/);
  assert.match(verdict.log, /\bgone\b/);
  assert.match(verdict.log, /@storytree\/widget\/actions/);
});

test("7.33 · escape_0d2a7f536cdc · names the branch's module exports directly and through export * from a sibling file are found, so only the name it no longer exports fails the check", async (t) => {
  const all = "export const direct = 1;\nexport const sibling = 2;\nexport const gone = 3;\n";
  const { root, factory } = fixture(t, {
    linked: withActions(all),
    branch: withActions('export const direct = 1;\nexport * from "./inner.mjs";\n', { "packages/widget/src/inner.mjs": "export const sibling = 2;\n" }),
    plugins: plain({ "src/x.mjs": reachOf(`const { direct, sibling } = ${REACH_ACTIONS}`, `const { gone } = ${REACH_ACTIONS}`) }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /src\/x\.mjs:4\b/);
  assert.match(verdict.error, /\bgone\b/);
  assert.doesNotMatch(verdict.error, /src\/x\.mjs:3\b/);
  assert.doesNotMatch(verdict.error, /\bdirect\b/);
  assert.doesNotMatch(verdict.error, /\bsibling\b/);
});

test("7.33 · escape_0d2a7f536cdc · an aliased destructure { kept: local } reads the key kept, not the alias local, and a missing key is named by the key", async (t) => {
  const { root, factory } = fixture(t, {
    linked: withActions("export const kept = 1;\nexport const gone = 2;\n"),
    branch: withActions("export const kept = 1;\n"),
    plugins: plain({ "src/x.mjs": reachOf(`const { kept: local, gone: other } = ${REACH_ACTIONS}`) }),
  });
  const verdict = await run(root, factory);
  assert.equal(verdict.code, 1, verdict.log + verdict.error);
  assert.match(verdict.error, /src\/x\.mjs:3\b/);
  assert.match(verdict.error, /\bgone\b/);
  assert.doesNotMatch(verdict.error, /\bkept\b/);
  assert.doesNotMatch(verdict.error, /\blocal\b/);
  assert.doesNotMatch(verdict.error, /\bother\b/);
});

const TYPES_SCRIPT = fileURLToPath(new URL("./factory-types.mjs", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

function settingsNaming(t, factory) {
  const home = mkdtempSync(path.join(tmpdir(), "factory-types-home-"));
  t.after(() => removeTemp(home));
  setFactory(factory, home);
  return home;
}

function scriptIn(root, home, { args = [], forRun } = {}) {
  const env = { ...process.env, STORYTREE_HOME: home, STORYTREE_CHECKOUT: storytree, NODE_TEST_CONTEXT: undefined, STORYTREE_FACTORY: forRun };
  return spawnSync(process.execPath, ["--import", TSX, TYPES_SCRIPT, ...args], { cwd: root, env, encoding: "utf8" });
}

function decisionIn(root, home, options) {
  const run = scriptIn(root, home, { ...options, args: ["--when"] });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split("\n").at(-1));
}

const BROKEN_THREE_WAYS = {
  "src/typed.ts": 'import { make } from "@storytree/widget";\n\nexport const out = make({ a: "x", b: 1 });\n',
  "src/plain.mjs": 'import { gone } from "@storytree/widget/plain";\n\nexport const out = gone;\n',
  "src/reached.mjs": 'const checkout = process.cwd();\n\nawait reach(checkout, "@storytree/widget/actions");\n',
};

function sharingFixture(t, names) {
  const manifest = (exports) => JSON.stringify({ name: "@storytree/widget", type: "module", exports });
  const side = (exports, index, plain) => ({
    "package.json": rootOf({ "@storytree/widget": "workspace:*" }),
    "packages/widget/package.json": manifest(exports),
    "packages/widget/src/index.ts": index,
    "packages/widget/src/plain.mjs": plain,
    "packages/widget/src/plain.d.mts": NO_NAMES,
    "packages/widget/src/actions.mjs": NO_NAMES,
  });
  const exports = { ".": "./src/index.ts", "./plain": "./src/plain.mjs" };
  const made = fixture(t, {
    linked: side({ ...exports, "./actions": "./src/actions.mjs" }, MAKE_WITH_B, "export const gone = 1;\n"),
    branch: { ...side(exports, MAKE_WITHOUT_B, NO_NAMES), "factory/plugins/shared/package.json": JSON.stringify({ name: "shared", type: "module" }) },
    plugins: Object.fromEntries(names.map((name) => [name, { files: BROKEN_THREE_WAYS }])),
  });
  put(made.root, "packages/widget/src/changed.ts", "export const changed = 1;\n");
  return made;
}

const failedPlugins = (stderr) => [...stderr.matchAll(/^ {2}([\w-]+): /gm)].map(([, name]) => name);

test("7.39 · check:factory-types reads the factory folder this computer's settings name, leaving out a plugin that also stands in the checkout's factory/plugins, and is NOT RUN with the reason when that folder holds no other plugin or is absent", async (t) => {
  const { root, factory } = sharingFixture(t, ["shared", "voice"]);
  const home = settingsNaming(t, factory);

  assert.equal(decisionIn(root, home).run, true);
  const checked = scriptIn(root, home);
  assert.equal(checked.status, 1, checked.stdout + checked.stderr);
  assert.deepEqual(failedPlugins(checked.stderr), ["voice", "voice", "voice"], checked.stderr);
  assert.match(checked.stderr, /voice: src\/typed\.ts:3:\d+ TS2353 /);
  assert.match(checked.stderr, /voice: src\/plain\.mjs:1 imports gone /);
  assert.match(checked.stderr, /voice: src\/reached\.mjs:3 reach of @storytree\/widget\/actions/);
  assert.doesNotMatch(checked.stdout + checked.stderr, /shared/);

  await removeTemp(path.join(factory, "plugins", "voice"));
  const only = decisionIn(root, home);
  assert.equal(only.run, false, JSON.stringify(only));
  assert.ok(only.reason.includes(factory), `the reason names the folder with no other plugin: ${only.reason}`);

  await removeTemp(factory);
  const absent = decisionIn(root, home);
  assert.equal(absent.run, false, JSON.stringify(absent));
  assert.ok(absent.reason.includes(factory), `the reason names the absent folder: ${absent.reason}`);
});

test("7.39 · check:factory-types reads STORYTREE_FACTORY's folder, not the settings', when it is set", (t) => {
  const named = sharingFixture(t, ["shared", "settled"]);
  const given = sharingFixture(t, ["shared", "voice"]);
  const home = settingsNaming(t, named.factory);

  const checked = scriptIn(given.root, home, { forRun: given.factory });
  assert.equal(checked.status, 1, checked.stdout + checked.stderr);
  assert.deepEqual(failedPlugins(checked.stderr), ["voice", "voice", "voice"], checked.stderr);
  assert.doesNotMatch(checked.stdout + checked.stderr, /shared|settled/);
});

test("7.39 · check:factory-types leaves out a plugin whose package.json names in `frozen` where it lives now, reads one with no or an unreadable package.json, and is NOT RUN with the reason when only shared and frozen plugins are left", async (t) => {
  const { root, factory } = sharingFixture(t, ["bare", "shared", "spend", "thawed", "torn", "voice"]);
  const plugin = (name, file) => path.join(factory, "plugins", name, file);
  put(factory, "plugins/spend/package.json", JSON.stringify({ name: "spend", type: "module", frozen: "factory/plugins/session-manager/src/spend" }));
  put(factory, "plugins/thawed/package.json", JSON.stringify({ name: "thawed", type: "module", frozen: false }));
  put(factory, "plugins/torn/package.json", "{ torn");
  await Promise.all([plugin("bare", "package.json"), plugin("bare", "tsconfig.json"), plugin("torn", "tsconfig.json")].map(removeTemp));
  const home = settingsNaming(t, factory);

  const checked = scriptIn(root, home);
  assert.equal(checked.status, 1, checked.stdout + checked.stderr);
  assert.deepEqual([...new Set(failedPlugins(checked.stderr))].sort(), ["bare", "thawed", "torn", "voice"], checked.stderr);
  assert.doesNotMatch(checked.stdout + checked.stderr, /spend/);

  await Promise.all(["bare", "thawed", "torn", "voice"].map((name) => removeTemp(path.join(factory, "plugins", name))));
  const only = decisionIn(root, home);
  assert.equal(only.run, false, JSON.stringify(only));
  assert.ok(only.reason.includes(factory), `the reason names the folder with no plugin to read: ${only.reason}`);
  assert.match(only.reason, /frozen/);
});

test("7.41 · check:factory-types reads an export typed by a .d.mts beside its .mjs through that declaration, so a typechecked plugin importing it gets no missing-declaration error", async (t) => {
  const side = {
    "packages/widget/package.json": widget({ "./test-scope": "./src/test-scope.mjs" }),
    "packages/widget/src/test-scope.mjs": "export const changedFiles = (root) => [root];\n",
    "packages/widget/src/test-scope.d.mts": "export declare const changedFiles: (root: string) => string[];\n",
  };
  const { root, factory } = fixture(t, {
    linked: side,
    branch: side,
    plugins: { demo: { files: { "src/use.ts": 'import { changedFiles } from "@storytree/widget/test-scope";\n\nexport const out: string[] = changedFiles("x");\n' } } },
  });
  const verdict = await run(root, factory);
  assert.deepEqual(verdict, { code: 0, log: "the factory's plugins typecheck against this branch's packages (demo)", error: "" });
});
