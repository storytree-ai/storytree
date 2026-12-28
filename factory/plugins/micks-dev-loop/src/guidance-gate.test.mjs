import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { reach } from "./reach.mjs";
import { checkout, gate, storytree } from "./testing.mjs";

const factory = fileURLToPath(new URL("../../..", import.meta.url));
const CLAUDE = "# Hand-written header\n<!-- storytree:guidance START -->\nrole\n<!-- storytree:guidance END -->\n";
const guided = (t) => checkout(t, { "CLAUDE.md": CLAUDE, "AGENTS.md": "role\n", ".claude/agents/reader.md": "reader\n" });

async function decision(root, flags) {
  const { calls, table } = await gate(root, () => 0, flags);
  return { run: calls.includes("check:guidance"), row: table.split("\n").find((line) => line.includes("check:guidance")) };
}

test("7.1 the gate marks guidance NOT RUN with its reason, without failing, when no generated guidance changed", async (t) => {
  const { root, write } = guided(t);
  write("packages/example/src/change.ts", "changed\n");
  const { code, calls, table } = await gate(root);
  assert.equal(code, 0);
  assert.ok(!calls.includes("check:guidance"));
  assert.match(table, /NOT RUN\s+check:guidance.*no role or note change/);
  assert.match(table, /--guidance/, "library-only edits need an explicit way to request the check");
});

test("7.1 --guidance runs the check for a library-only edit, and a failing check turns the gate red", async (t) => {
  const { root } = guided(t);
  const { code, calls, table } = await gate(root, (step) => (step === "check:guidance" ? 1 : 0), { guidance: true });
  assert.ok(calls.includes("check:guidance"));
  assert.equal(code, 1);
  assert.match(table, /FAIL\s+check:guidance/);
});

test("7.1 guidance follows branch and working-tree role edits, including added and deleted role files and a generated skill", async (t) => {
  const { root, write, git } = guided(t);
  assert.equal((await decision(root)).run, false);
  write("CLAUDE.md", CLAUDE.replace("Hand-written header", "pnpm gate"));
  assert.equal((await decision(root)).run, false, "the hand-written header is not a library role");
  write("CLAUDE.md", CLAUDE.replace("\nrole\n", "\nRole\n"));
  assert.equal((await decision(root)).run, true, "an edit that keeps the role's length still counts");
  git("add", "CLAUDE.md");
  git("commit", "-qm", "changed root role");
  assert.equal((await decision(root)).run, true, "committed role edits still count");
  write("CLAUDE.md", CLAUDE);
  assert.equal((await decision(root)).run, false);
  write(".codex/agents/new.toml", "new role");
  assert.equal((await decision(root)).run, true, "untracked generated roles count");
  rmSync(path.join(root, ".codex"), { recursive: true });
  rmSync(path.join(root, ".claude/agents/reader.md"));
  assert.equal((await decision(root)).run, true, "removed generated roles count");
  write(".claude/agents/reader.md", "reader\n");
  write(".agents/skills/grill-me/SKILL.md", "regenerated skill\n");
  const skill = await decision(root);
  assert.equal(skill.run, true);
  assert.match(skill.row, /\.agents\/skills\/grill-me\/SKILL\.md/, "the row names the skill file");
});

test("7.2 unreadable change scope requires guidance instead of guessing that nothing changed", async (t) => {
  const { root, git } = guided(t);
  git("update-ref", "-d", "refs/remotes/origin/main");
  const { run, row } = await decision(root);
  assert.equal(run, true);
  assert.match(row, /could not.*read/);
});

test("4.7 storytree's command line mounts this plugin's guidance build and check, and a run that fails is refused with what it said", async (t) => {
  const { standIn } = await reach(storytree, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const composition = standIn({ parts: [], owners: [], graph: {} }, "verbs", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(composition.failed, {});
  const family = composition.parts.flat().find(({ name }) => name === "guidance");
  assert.deepEqual(family.verbs.map(({ command }) => command.name), ["build", "check"]);
  const { root } = checkout(t);
  const check = family.verbs.find(({ command }) => command.name === "check");
  const before = process.env.STORYTREE_CHECKOUT;
  process.env.STORYTREE_CHECKOUT = root;
  try {
    await assert.rejects(check.act({}, { folder: root }), /@storytree\/repo-checks\/library-reach/);
  } finally {
    if (before === undefined) delete process.env.STORYTREE_CHECKOUT;
    else process.env.STORYTREE_CHECKOUT = before;
  }
});
