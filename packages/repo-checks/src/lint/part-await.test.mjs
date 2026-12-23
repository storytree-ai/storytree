import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { RULES } from "./index.mjs";
import { partAwaitProblems } from "./part-await.mjs";

const POOL = "packages/agent-pool";

const GUARDED = [
  `export async function main(argv) { return argv.length; }`,
  `if (process.argv[1] && import.meta.url.endsWith(process.argv[1])) {`,
  `  process.exitCode = await main(process.argv.slice(2));`,
  `}`,
].join("\n");

const message = ({ module, line, pkg = "@storytree/agent-pool", kind = "verbs", from = "./verbs", chain }) => `${module}:${line} holds a top-level await, and ${pkg}'s ${kind} part ${from} reaches it by static import (${chain.join(" → ")}), so a factory plugin standing in for ${pkg} cannot load that part: the plugin loader requires it synchronously, which refuses a top-level await (escape_52f3a00865d7); run a script entry without await (main(...).then(...)) or reach the module by a dynamic import`;

function workspace(t, files, { exports = { "./verbs": "./src/policy-verbs.mjs" }, storytree = { verbs: [{ from: "./verbs", export: "FAMILIES" }] }, imports } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "part-await-"));
  t.after(() => removeTemp(root));
  const all = { [`${POOL}/package.json`]: JSON.stringify({ name: "@storytree/agent-pool", exports, storytree, ...(imports ? { imports } : {}) }), ...files };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

test("14.17 · pnpm lint's part-await rule sits right after json-lines-readline, and refuses a top-level await inside a module-scope if that a verbs part reaches through two relative imports, with the exact module, line, part, import chain, escape_52f3a00865d7 and way out", async (t) => {
  const names = RULES.map(({ name }) => name);
  assert.equal(names[names.indexOf("json-lines-readline") + 1], "part-await");
  assert.equal(RULES.find(({ name }) => name === "part-await").problems, partAwaitProblems);

  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `import { cloud } from "./cloud.mjs";\nexport const FAMILIES = [cloud];\n`,
    [`${POOL}/src/cloud.mjs`]: `import { main } from "./feed.mjs";\nexport const cloud = main;\n`,
    [`${POOL}/src/feed.mjs`]: GUARDED,
  });
  assert.deepEqual(await partAwaitProblems(root), [
    message({ module: `${POOL}/src/feed.mjs`, line: 3, chain: [`${POOL}/src/policy-verbs.mjs`, `${POOL}/src/cloud.mjs`, `${POOL}/src/feed.mjs`] }),
  ]);
});

test("14.17 · a for await at module scope in the part's own file is refused with the chain holding just that module", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `export const FAMILIES = [];\nfor await (const line of source()) {\n  FAMILIES.push(line);\n}\nfunction source() { return []; }\n`,
  });
  assert.deepEqual(await partAwaitProblems(root), [
    message({ module: `${POOL}/src/policy-verbs.mjs`, line: 2, chain: [`${POOL}/src/policy-verbs.mjs`] }),
  ]);
});

test("14.17 · an export … from re-export is followed, so a part re-exporting a module holding a top-level await is refused with the re-exported module as the chain's last step", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `export { main as FAMILIES } from "./feed.mjs";\n`,
    [`${POOL}/src/feed.mjs`]: GUARDED,
  });
  assert.deepEqual(await partAwaitProblems(root), [
    message({ module: `${POOL}/src/feed.mjs`, line: 3, chain: [`${POOL}/src/policy-verbs.mjs`, `${POOL}/src/feed.mjs`] }),
  ]);
});

test("14.17 · an @storytree/<package>/<subpath> import is followed through that package's exports map into its file, named by its root-relative path in the chain", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `import { main } from "@storytree/other/sub";\nexport const FAMILIES = [main];\n`,
    "packages/other/package.json": JSON.stringify({ name: "@storytree/other", exports: { "./sub": "./lib/entry.mjs" } }),
    "packages/other/lib/entry.mjs": GUARDED,
  });
  assert.deepEqual(await partAwaitProblems(root), [
    message({ module: "packages/other/lib/entry.mjs", line: 3, chain: [`${POOL}/src/policy-verbs.mjs`, "packages/other/lib/entry.mjs"] }),
  ]);
});

test("14.17 · a relative .js specifier with no such file resolves to its sibling .ts, and an extensionless one to .ts, .mjs, .js or /index.ts", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: [`import "./a.js";`, `import "./b";`, `import "./c";`, `import "./d";`, `import "./e";`].join("\n") + "\n",
    [`${POOL}/src/a.ts`]: `await 1;\n`,
    [`${POOL}/src/b.ts`]: `await 1;\n`,
    [`${POOL}/src/c.mjs`]: `await 1;\n`,
    [`${POOL}/src/d.js`]: `await 1;\n`,
    [`${POOL}/src/e/index.ts`]: `await 1;\n`,
  });
  const chainTo = (file) => [`${POOL}/src/policy-verbs.mjs`, `${POOL}/src/${file}`];
  assert.deepEqual(await partAwaitProblems(root), [
    message({ module: `${POOL}/src/a.ts`, line: 1, chain: chainTo("a.ts") }),
    message({ module: `${POOL}/src/b.ts`, line: 1, chain: chainTo("b.ts") }),
    message({ module: `${POOL}/src/c.mjs`, line: 1, chain: chainTo("c.mjs") }),
    message({ module: `${POOL}/src/d.js`, line: 1, chain: chainTo("d.js") }),
    message({ module: `${POOL}/src/e/index.ts`, line: 1, chain: chainTo("e/index.ts") }),
  ]);
});

test("14.17 · an await site reached by two parts is reported once, for the first part by manifest key order, with its shortest import chain", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `import "./long.mjs";\nimport "./feed.mjs";\n`,
    [`${POOL}/src/long.mjs`]: `import "./feed.mjs";\n`,
    [`${POOL}/src/services.mjs`]: `import "./feed.mjs";\n`,
    [`${POOL}/src/feed.mjs`]: GUARDED,
  }, {
    exports: { "./verbs": "./src/policy-verbs.mjs", "./services": "./src/services.mjs" },
    storytree: { services: [{ name: "w", from: "./services", export: "w", run: "always" }], verbs: [{ from: "./verbs", export: "FAMILIES" }] },
  });
  assert.deepEqual(await partAwaitProblems(root), [
    message({ module: `${POOL}/src/feed.mjs`, line: 3, kind: "services", from: "./services", chain: [`${POOL}/src/services.mjs`, `${POOL}/src/feed.mjs`] }),
  ]);
});

test("14.17 · an await inside a function, arrow, class method or async generator passes, whether the module is reached by a part or is the part's own file", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `import "./fns.mjs";\nexport const FAMILIES = [];\nexport async function run() { return await 1; }\n`,
    [`${POOL}/src/fns.mjs`]: [
      `export async function a() { await 1; for await (const x of y()) x; }`,
      `export const b = async () => { await 2; };`,
      `export class C { async m() { await 3; } static async s() { await 4; } }`,
      `export const o = { async m() { await 5; } };`,
      `export async function* g() { await 6; yield 7; }`,
    ].join("\n") + "\n",
  });
  assert.deepEqual(await partAwaitProblems(root), []);
});

test("14.17 · a module reached only by a dynamic import(), whether inside a function or at module scope, passes even when it holds a top-level await", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `export const FAMILIES = [];\nexport async function load() { return await import("./feed.mjs"); }\nexport const lazy = () => import("./other.mjs");\n`,
    [`${POOL}/src/feed.mjs`]: GUARDED,
    [`${POOL}/src/other.mjs`]: `await 1;\n`,
  });
  assert.deepEqual(await partAwaitProblems(root), []);
});

test("14.17 · the .then guard form of a script entry passes, as does a module no part reaches and a package outside the workspace", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `import { main } from "./feed.mjs";\nimport "left-pad";\nexport const FAMILIES = [main];\n`,
    [`${POOL}/src/feed.mjs`]: [
      `export async function main(argv) { return argv.length; }`,
      `if (process.argv[1] && import.meta.url.endsWith(process.argv[1])) {`,
      `  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });`,
      `}`,
    ].join("\n"),
    [`${POOL}/src/unreached.mjs`]: `await 1;\n`,
    "node_modules/left-pad/package.json": JSON.stringify({ name: "left-pad", exports: { ".": "./index.mjs" } }),
    "node_modules/left-pad/index.mjs": `await 1;\n`,
  });
  assert.deepEqual(await partAwaitProblems(root), []);
});

test("14.17 · a # specifier is followed through the importing module's own package's imports map into its file, so a part reaching a top-level await through a #alias is refused, and a # specifier the map does not name resolves to nothing (escape_52f3a00865d7, drill_f7f8f0b4d9b1)", async (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `import { RELEASE } from "#journey/release";\nimport "#journey/unmapped";\nexport const FAMILIES = [RELEASE];\n`,
    [`${POOL}/src/release.ts`]: `export const RELEASE = await Promise.resolve("x");\n`,
  }, { imports: { "#journey/release": "./src/release.ts" } });
  assert.deepEqual(await partAwaitProblems(root), [
    message({ module: `${POOL}/src/release.ts`, line: 1, chain: [`${POOL}/src/policy-verbs.mjs`, `${POOL}/src/release.ts`] }),
  ]);
});

test("14.17 · a workspace package.json that is not valid JSON fails the rule with an error naming its repo-relative path and saying it is not valid JSON", (t) => {
  const root = workspace(t, {
    [`${POOL}/src/policy-verbs.mjs`]: `export const FAMILIES = [];\n`,
    "packages/broken/package.json": "{ \"name\": \"@storytree/broken\", ",
  });
  assert.throws(() => partAwaitProblems(root), (error) => error instanceof Error && !(error instanceof SyntaxError) && /packages\/broken\/package\.json/.test(error.message) && /not valid JSON/.test(error.message));
});

test("14.18 · pnpm lint's part-await rule reports a top-level await that the part of a package under factory/plugins/ reaches, with its module, line, part and import chain there", async (t) => {
  const plugin = "factory/plugins/voice";
  const root = workspace(t, {
    [`${plugin}/package.json`]: JSON.stringify({ name: "@storytree/voice", exports: { "./verbs": "./src/verbs.mjs" }, storytree: { verbs: [{ from: "./verbs", export: "FAMILIES" }] } }),
    [`${plugin}/src/verbs.mjs`]: `import { main } from "./feed.mjs";\nexport const FAMILIES = [main];\n`,
    [`${plugin}/src/feed.mjs`]: GUARDED,
  });
  const problems = await partAwaitProblems(root);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.ok(problems[0].startsWith(`${plugin}/src/feed.mjs:3 holds a top-level await, and @storytree/voice's verbs part ./verbs reaches it by static import (${plugin}/src/verbs.mjs → ${plugin}/src/feed.mjs)`), problems[0]);
  assert.match(problems[0], /escape_52f3a00865d7/);
});
