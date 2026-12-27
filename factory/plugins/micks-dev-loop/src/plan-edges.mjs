import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reach } from "./reach.mjs";

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

export function storyPackages(checkout) {
  return reach(checkout, "@storytree/map/package-of", ["@storytree/repo-checks/capability-list"]);
}

function packagesOf(story, named) {
  return named.packageOf(story) === "app" ? ["packages/app", "apps/desktop"] : named.packageFolders(story);
}

function manifestAt(root, dir) {
  const file = path.join(root, dir, "package.json");
  if (!existsSync(file)) return undefined;
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  return { name: manifest.name, deps: FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})) };
}

export function planEdgeProblems(root, tree, named) {
  return edgeProblems(root, tree, named).map(({ text }) => text);
}

export function planEdgeVerdict(root, tree, changed, named) {
  const touches = (dirs) => changed === undefined || changed.some((file) => dirs.some((dir) => file.replaceAll("\\", "/").startsWith(`${dir}/`)));
  const failing = [];
  const notes = [];
  for (const { text, from, to } of edgeProblems(root, tree, named)) (touches(from) && touches(to) ? failing : notes).push(text);
  return { failing, notes };
}

function edgeProblems(root, tree, named) {
  const manifests = new Map();
  for (const story of tree.stories) {
    const found = packagesOf(story, named).map((dir) => ({ dir, ...manifestAt(root, dir) })).filter((at) => at.name !== undefined);
    if (found.length > 0) manifests.set(story.id, found);
  }
  const byName = new Map();
  for (const found of manifests.values()) for (const at of found) byName.set(at.name, at);
  const reachFrom = (names) => {
    const seen = new Set();
    for (const stack = [...names]; stack.length > 0;) {
      const next = stack.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(byName.get(next)?.deps ?? []));
    }
    return seen;
  };

  const owner = new Map(tree.stories.flatMap((story) => story.capabilities.map((capability) => [capability.id, { story, capability }])));
  const problems = [];
  for (const story of tree.stories) {
    const own = manifests.get(story.id);
    if (own === undefined) continue;
    const reached = reachFrom(own.flatMap((at) => at.deps));
    for (const capability of story.capabilities) {
      for (const on of capability.dependsOn) {
        const other = owner.get(on);
        if (other === undefined || other.story.id === story.id) continue;
        const theirs = manifests.get(other.story.id);
        if (theirs === undefined || theirs.some((at) => reached.has(at.name))) continue;
        problems.push({
          from: own.map((at) => at.dir),
          to: theirs.map((at) => at.dir),
          text: `${story.title}'s "${capability.title}" depends on ${other.story.title}'s "${other.capability.title}", but ${own.map((at) => at.name).join(" and ")} does not depend on ${theirs.map((at) => at.name).join(" or ")}, directly or not: drop the plan edge, or raise a question for the code edge (ADR-0840 D2)`,
        });
      }
    }
  }
  return problems;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  if (process.argv.includes("--when")) console.log(JSON.stringify({ run: true }));
  else {
    const named = await storyPackages(root);
    const { withLibrary } = await reach(root, "@storytree/repo-checks/library-reach");
    const { changedFiles } = await reach(root, "@storytree/base-dev-loop/test-scope");
    const { branchTree, currentBranch } = await reach(root, "@storytree/repo-checks/capability-list");
    let changed;
    let branch;
    try {
      changed = changedFiles(root);
    } catch {}
    try {
      branch = currentBranch(root);
    } catch {}
    const verdict = await withLibrary((library) => branchTree(library, branch).then((tree) => planEdgeVerdict(root, tree, changed, named)), "pnpm check:plan-edges");
    if (verdict === undefined) process.exitCode = 1;
    else {
      if (verdict.notes.length > 0) {
        console.log(`Note, not failing: edges between stories this branch does not both change run against the code, for the depending story's owner to settle:\n${verdict.notes.map((problem) => `  ${problem}`).join("\n")}`);
      }
      if (verdict.failing.length > 0) {
        console.error(`The plan has edges between stories this branch changes that run against the code:\n${verdict.failing.map((problem) => `  ${problem}`).join("\n")}`);
        process.exitCode = 1;
      } else if (verdict.notes.length === 0) console.log("every edge between stories in the plan follows the code");
    }
  }
}
