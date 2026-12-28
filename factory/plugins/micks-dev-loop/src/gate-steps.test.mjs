import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { asked } from "./gate-steps.mjs";
import { reach } from "./reach.mjs";
import { checkout, removeTemp, storytree } from "./testing.mjs";

const factory = fileURLToPath(new URL("../../..", import.meta.url));

test("7.1, 7.17, 7.23, 7.24, 7.25, 7.27, 7.29, 7.32 · storytree's gate loads guidance, plan edges, guidance references, owner applies, the graduated checks, the factory types, the library API contract and the factory tests from this plugin's manifest, and no risk line, each run by the factory's own tsx", async () => {
  const { standIn } = await reach(storytree, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const composition = standIn({ parts: [], owners: [], graph: {} }, "gateSteps", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(composition.failed, {});
  assert.deepEqual(composition.parts.map(({ name }) => name), ["check:guidance", "check:plan-edges", "check:guidance-refs", "check:owner-applies", "check:graduated", "check:factory-types", "check:library-api-contract", "check:factory-tests"]);
  assert.deepEqual(composition.owners, Array(8).fill("micks-dev-loop"));
  for (const step of composition.parts) {
    const { command, args, shell } = step.command({ root: storytree });
    assert.equal(command, process.execPath);
    assert.equal(shell, false, `${step.name} runs its script with no shell`);
    assert.match(args[1], /^file:.*\/tsx\//, `${step.name} runs under a tsx it found itself`);
  }
});

test("7.17 · a check whose script cannot say whether it applies runs, saying why", () => {
  const decision = asked("no-such-check.mjs", storytree);
  assert.equal(decision.run, true);
  assert.match(decision.reason, /^no-such-check\.mjs could not say whether it applies \(.*\); checking conservatively$/);
});

function planted(t, plan) {
  const root = createRequire(path.join(storytree, "package.json"));
  const list = root.resolve("@storytree/repo-checks/capability-list");
  const real = (file) => JSON.stringify(pathToFileURL(file).href);
  const json = (value) => JSON.stringify({ type: "module", ...value });
  const module = (name, ...entries) => ({
    [`node_modules/@storytree/${name}/package.json`]: json({ name: `@storytree/${name}`, exports: Object.fromEntries(entries.map(([entry]) => [`./${entry}`, `./${entry}.mjs`])) }),
    ...Object.fromEntries(entries.map(([entry, text]) => [`node_modules/@storytree/${name}/${entry}.mjs`, text])),
  });
  const tree = { stories: Object.entries(plan).map(([title, { part, on }]) => ({ id: `story-${title}`, title, capabilities: [{ id: `cap-${title}`, title: part, dependsOn: on.map((other) => `cap-${other}`) }] })) };
  const { root: folder, write } = checkout(t, {
    ".gitignore": "node_modules/\n",
    "package.json": json({ name: "planted", private: true }),
    "packages/shop/package.json": json({ name: "@storytree/shop", dependencies: { "@storytree/till": "workspace:*" } }),
    "packages/till/package.json": json({ name: "@storytree/till" }),
    ...module("repo-checks",
      ["capability-list", `export { branchTree, currentBranch } from ${real(list)};\n`],
      ["library-reach", `export const withLibrary = async (use) => use({ projectTree: async () => (${JSON.stringify(tree)}) });\n`]),
    ...module("map", ["package-of", `export { packageFolders, packageOf, packagesOf } from ${real(createRequire(list).resolve("@storytree/map/package-of"))};\n`]),
    ...module("base-dev-loop", ["test-scope", `export { changedFiles } from ${real(root.resolve("@storytree/base-dev-loop/test-scope"))};\n`]),
  });
  write("packages/shop/src/shelf.mjs", "export const shelf = [];\n");
  write("packages/till/src/drawer.mjs", "export const drawer = [];\n");
  return folder;
}

async function planEdgesIn(folder) {
  const { standIn } = await reach(storytree, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const composition = standIn({ parts: [], owners: [], graph: {} }, "verbs", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(composition.failed, {});
  const verb = composition.parts.flat().find(({ name }) => name === "gate-checks")?.verbs.find(({ command }) => command.name === "plan-edges");
  assert.ok(verb, "the manifest mounts no `storytree gate-checks plan-edges`");
  const before = process.env.STORYTREE_CHECKOUT;
  delete process.env.STORYTREE_CHECKOUT;
  try {
    return await verb.act({}, { folder });
  } finally {
    process.env.STORYTREE_CHECKOUT = before;
  }
}

test("7.36 · storytree gate-checks plan-edges, called from a checkout whose plan's edges follow the code, answers with what the check printed", async (t) => {
  const folder = planted(t, { "The shop": { part: "1 · the shelf", on: ["The till"] }, "The till": { part: "1 · the drawer", on: [] } });
  assert.deepEqual(await planEdgesIn(folder), { text: "every edge between stories in the plan follows the code" });
});

test("7.36 · storytree gate-checks plan-edges, called from a checkout where an edge of the branch's runs against the code, is refused with what the check printed", async (t) => {
  const folder = planted(t, { "The shop": { part: "1 · the shelf", on: [] }, "The till": { part: "1 · the drawer", on: ["The shop"] } });
  await assert.rejects(planEdgesIn(folder), {
    message: "The plan has edges between stories this branch changes that run against the code:\n  The till's \"1 · the drawer\" depends on The shop's \"1 · the shelf\", but @storytree/till does not depend on @storytree/shop, directly or not: drop the plan edge, or raise a question for the code edge (ADR-0840 D2)",
  });
});

test("7.36 · storytree gate-checks plan-edges, called from a subfolder of a checkout where an edge of the branch's runs against the code, is refused with the same text as from the root", async (t) => {
  const folder = planted(t, { "The shop": { part: "1 · the shelf", on: [] }, "The till": { part: "1 · the drawer", on: ["The shop"] } });
  await assert.rejects(planEdgesIn(path.join(folder, "packages", "shop")), {
    message: "The plan has edges between stories this branch changes that run against the code:\n  The till's \"1 · the drawer\" depends on The shop's \"1 · the shelf\", but @storytree/till does not depend on @storytree/shop, directly or not: drop the plan edge, or raise a question for the code edge (ADR-0840 D2)",
  });
});

test("7.36 · storytree gate-checks plan-edges, called from a folder in no git checkout, is refused, saying to run it in a storytree checkout", async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "micks-dev-loop-plain-"));
  t.after(() => removeTemp(folder));
  await assert.rejects(planEdgesIn(folder), { message: `${folder} is in no git checkout, so there is nothing to check: run it in a storytree checkout` });
});
