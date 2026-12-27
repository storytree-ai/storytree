import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { planEdgeProblems, planEdgeVerdict, storyPackages } from "./plan-edges.mjs";
import { removeTemp, storytree } from "./testing.mjs";

const named = await storyPackages(storytree);

function plant(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "plan-edges-"));
  t.after(() => removeTemp(dir));
  const manifests = {
    "packages/shop": { name: "@storytree/shop", dependencies: { "@storytree/till": "workspace:*" } },
    "packages/till": { name: "@storytree/till", devDependencies: { "@storytree/bank": "workspace:*" } },
    "packages/bank": { name: "@storytree/bank" },
    "packages/app": { name: "@storytree/app" },
    "packages/processes": { name: "@storytree/processes" },
    "apps/desktop": { name: "@storytree/desktop", devDependencies: { "@storytree/processes": "workspace:*" } },
  };
  for (const [at, manifest] of Object.entries(manifests)) {
    mkdirSync(path.join(dir, at), { recursive: true });
    writeFileSync(path.join(dir, at, "package.json"), JSON.stringify(manifest));
  }
  return dir;
}

function plan(dependsOn) {
  return { stories: Object.entries(dependsOn).map(([title, on]) => ({ id: `story-${title}`, title, capabilities: [{ id: `cap-${title}`, title: `1 · ${title}'s part`, dependsOn: on.map((other) => `cap-${other}`) }] })) };
}

test("7.23 a capability depending on another story's against the code's direction is refused; with it, directly or not, it passes", (t) => {
  const root = plant(t);
  assert.deepEqual(planEdgeProblems(root, plan({ "The shop": ["The till", "The bank"], "The till": [], "The bank": [], "The app": ["The processes"], "The processes": [] }), named), []);
  const problems = planEdgeProblems(root, plan({ "The shop": [], "The till": [], "The bank": ["The shop"], "The app": [], "The processes": ["The app"] }), named);
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems.join("\n"), /The bank.*The shop.*@storytree\/bank.*@storytree\/shop/);
  assert.match(problems.join("\n"), /The processes.*The app/);
});

test("7.23 a branch fails only on edges between stories whose packages it changes; any other edge is a note naming it", (t) => {
  const root = plant(t);
  const tree = plan({ "The shop": [], "The till": [], "The bank": ["The shop"], "The app": [], "The processes": ["The app"] });
  const verdict = planEdgeVerdict(root, tree, ["packages/bank/src/vault.ts", "packages/shop/package.json", "README.md"], named);
  assert.equal(verdict.failing.length, 1, verdict.failing.join("\n"));
  assert.match(verdict.failing[0], /The bank.*The shop/);
  assert.equal(verdict.notes.length, 1, verdict.notes.join("\n"));
  assert.match(verdict.notes[0], /The processes.*The app/);
  const elsewhere = planEdgeVerdict(root, tree, ["packages/till/src/drawer.ts"], named);
  assert.deepEqual(elsewhere.failing, []);
  assert.equal(elsewhere.notes.length, 2);
  const oneSide = planEdgeVerdict(root, tree, ["packages/bank/src/vault.ts"], named);
  assert.deepEqual(oneSide.failing, [], "a branch changing only the depending story's package is not held to the edge");
  assert.equal(oneSide.notes.length, 2);
  assert.equal(planEdgeVerdict(root, tree, undefined, named).failing.length, 2, "a branch git cannot read is held to every edge");
});

test("7.40 · a plugin story's package is read at factory/plugins/<plugin>: a dependency against its package direction is reported as one under packages/ is, and a branch changing the plugin's files counts as changing that story", (t) => {
  const root = plant(t);
  mkdirSync(path.join(root, "factory/plugins/micks-till"), { recursive: true });
  writeFileSync(path.join(root, "factory/plugins/micks-till/package.json"), JSON.stringify({ name: "micks-till", dependencies: { "@storytree/bank": "workspace:*" } }));
  const tree = (pluginOn, shopOn) => ({ stories: [
    { id: "story-till-plugin", title: "Mick's till", plugin: "micks-till", capabilities: [{ id: "cap-plugin", title: "1 · the drawer", dependsOn: pluginOn }] },
    { id: "story-shop", title: "The shop", capabilities: [{ id: "cap-shop", title: "1 · the shelf", dependsOn: shopOn }] },
    { id: "story-bank", title: "The bank", capabilities: [{ id: "cap-bank", title: "1 · the vault", dependsOn: [] }] },
  ] });
  const against = 'Mick\'s till\'s "1 · the drawer" depends on The shop\'s "1 · the shelf", but micks-till does not depend on @storytree/shop, directly or not: drop the plan edge, or raise a question for the code edge (ADR-0840 D2)';
  assert.deepEqual(planEdgeProblems(root, tree(["cap-shop", "cap-bank"], []), named), [against]);
  assert.deepEqual(planEdgeProblems(root, tree([], ["cap-plugin"]), named), [
    'The shop\'s "1 · the shelf" depends on Mick\'s till\'s "1 · the drawer", but @storytree/shop does not depend on micks-till, directly or not: drop the plan edge, or raise a question for the code edge (ADR-0840 D2)',
  ]);
  assert.deepEqual(planEdgeVerdict(root, tree(["cap-shop"], []), ["factory/plugins/micks-till/src/drawer.mjs", "packages/shop/src/shelf.ts"], named), { failing: [against], notes: [] });
  assert.deepEqual(planEdgeVerdict(root, tree(["cap-shop"], []), ["packages/shop/src/shelf.ts"], named), { failing: [], notes: [against] });
});
