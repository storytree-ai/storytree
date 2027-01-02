import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cliUsage, staleRefs } from "./guidance-refs.mjs";
import { removeTemp } from "./testing.mjs";

const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const script = fileURLToPath(new URL("./guidance-refs.mjs", import.meta.url));

const usage = {
  families: ["workspace", "arc"],
  lines: {
    workspace: ["storytree workspace claim <increment|capability> [<capability> ...] --reason <text>", "storytree workspace release <increment>", "storytree workspace <increment>"],
    arc: ["storytree arc increment show <id> [--json]", "storytree arc list"],
  },
};

function plant(t, files = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "guidance-refs-"));
  t.after(() => removeTemp(dir));
  const all = { "package.json": JSON.stringify({ scripts: { lint: "eslint ." } }), "packages/real/x.mjs": "export {};\n", ...files };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

function reported(t, lines, given = usage) {
  return staleRefs(plant(t, { "CLAUDE.md": `${lines.join("\n")}\n` }), given).map(({ name }) => name).sort();
}

test("7.29 · a missing name is reported with its guidance file, 1-based line, name, a reason and the library record the file was generated from", (t) => {
  const root = plant(t, {
    "CLAUDE.md": ["# Hand-written", "- see `packages/nope/hand.mjs`", "<!-- storytree:guidance START generated -->", "", "- see `packages/nope/spine.mjs`", "<!-- storytree:guidance END -->"].join("\n"),
    "AGENTS.md": "# Agents\n\n```\npnpm nope-agents\n```\n",
    ".claude/agents/builder.md": '<!-- GENERATED from the library\'s "builder" agent role; do not edit -->\n\nRun `packages/nope/role.mjs`.\n',
    ".claude/skills/build-and-review/SKILL.md": '---\nname: build-and-review\n---\n<!-- GENERATED from the library\'s "Build and review loop" process; do not edit -->\nRun `packages/nope/skill.mjs`.\n',
  });
  const found = staleRefs(root, usage);
  const by = (name) => found.find((ref) => ref.name === name);
  assert.equal(found.length, 5, JSON.stringify(found));
  assert.deepEqual([by("packages/nope/hand.mjs").file, by("packages/nope/hand.mjs").line], ["CLAUDE.md", 2]);
  assert.match(by("packages/nope/hand.mjs").record, /hand-written/);
  assert.match(by("packages/nope/hand.mjs").record, /CLAUDE\.md/);
  assert.deepEqual([by("packages/nope/spine.mjs").file, by("packages/nope/spine.mjs").line], ["CLAUDE.md", 5]);
  assert.match(by("packages/nope/spine.mjs").record, /session-orchestrator/);
  assert.match(by("packages/nope/spine.mjs").record, /agent role/);
  assert.deepEqual([by("pnpm nope-agents").file, by("pnpm nope-agents").line], ["AGENTS.md", 4]);
  assert.match(by("pnpm nope-agents").record, /session-orchestrator/);
  assert.match(by("pnpm nope-agents").record, /agent role/);
  assert.deepEqual([by("packages/nope/role.mjs").file, by("packages/nope/role.mjs").line], [".claude/agents/builder.md", 3]);
  assert.match(by("packages/nope/role.mjs").record, /builder/);
  assert.match(by("packages/nope/role.mjs").record, /agent role/);
  assert.deepEqual([by("packages/nope/skill.mjs").file, by("packages/nope/skill.mjs").line], [".claude/skills/build-and-review/SKILL.md", 5]);
  assert.match(by("packages/nope/skill.mjs").record, /Build and review loop/);
  assert.match(by("packages/nope/skill.mjs").record, /process/);
  for (const ref of found) assert.match(ref.why, /\S/);
});

test("7.29 · a repository path in code is reported when its first segment is at the root and it is not; a present path, another root's path, a glob, a placeholder, a home, a URL or an absolute path is not", (t) => {
  assert.deepEqual(
    reported(t, ["- `packages/nope/x.mjs`, `packages/real/x.mjs`, `src/plan-edges.mjs`", "- `packages/*/x.mjs` `packages/<name>/x.mjs` `~/packages/nope` `$HOME/packages/nope` `https://packages/nope` `/packages/nope/x`", "```", "packages/nope/y.mjs", "```"]),
    ["packages/nope/x.mjs", "packages/nope/y.mjs"],
  );
});

test("7.29 · a path wrapped in brackets or quotes or followed by punctuation is reported by its name alone, and each command chained with &&, ||, ; or | is read, spaced or not", (t) => {
  assert.deepEqual(
    reported(t, ["```", '("packages/nope/wrapped.mjs"), packages/nope/listed.mjs, packages/nope/ended.mjs.:', "```", "- `pnpm lint&&pnpm nope-and` `pnpm lint || pnpm nope-or` `pnpm lint; pnpm nope-semi` `pnpm lint | pnpm nope-pipe`"]),
    ["packages/nope/ended.mjs", "packages/nope/listed.mjs", "packages/nope/wrapped.mjs", "pnpm nope-and", "pnpm nope-or", "pnpm nope-pipe", "pnpm nope-semi"],
  );
});

test("7.29 · pnpm <word>, pnpm run <word> and pnpm -s <word> are reported when the word is neither a package.json script nor a pnpm built-in", (t) => {
  const names = reported(t, ["- `pnpm nope` `pnpm run nope-run` `pnpm -s nope-s`", "- `pnpm lint` `pnpm run lint` `pnpm -s lint` `pnpm install` `pnpm add x` `pnpm exec x` `pnpm dlx x`", "- `pnpm storytree arc list`"]);
  assert.deepEqual(names.map((name) => name.split(" ").at(-1)).sort(), ["nope", "nope-run", "nope-s"]);
  assert.ok(names.includes("pnpm nope"), names.join(", "));
});

test("7.29 · a storytree family the CLI lacks, a command no usage line of its family reaches and a flag no reaching usage line lists are reported, with or without pnpm before them; a known command and flag are not", (t) => {
  const names = reported(t, [
    "- `storytree nofamily` `storytree arc nope` `pnpm storytree arc nope2` `pnpm -s storytree arc nope3`",
    "- `storytree arc list --nope` `storytree workspace release --reason x` `pnpm storytree workspace claim inc --nope2`",
    "- `storytree arc list` `storytree arc increment show inc --json` `storytree workspace claim inc cap --reason why` `pnpm storytree arc list` `storytree arc list extra` `storytree workspace anything`",
    "```",
    "storytree arc nope4",
    "```",
  ]);
  assert.deepEqual(names.map((name) => name.replace(/^pnpm (-s )?/, "")).sort(), ["--nope", "--nope2", "--reason", "storytree arc nope", "storytree arc nope2", "storytree arc nope3", "storytree arc nope4", "storytree nofamily"].sort());
  assert.ok(names.includes("storytree arc nope") && names.includes("storytree nofamily"), names.join(", "));
});

test("7.29 · behind env, a NAME=\"quoted value\" word, time, timeout, sudo or a keyword, a missing pnpm script and a missing storytree family, command or flag are reported as the bare command's are, and present ones are not", (t) => {
  const commands = [
    "pnpm nope", "pnpm storytree arc nope2", "storytree nofamily", "storytree arc list --nope",
    "pnpm lint", "pnpm storytree arc list", "storytree arc increment show inc --json",
  ];
  const missing = ["--nope", "pnpm nope", "storytree arc nope2", "storytree nofamily"];
  const forms = ["", "env A=1 ", 'A="x y" ', "time ", "timeout 600 ", "sudo ", "then "];
  const found = forms.map((before) => [before, reported(t, commands.map((command) => `- \`${before}${command}\``))]);
  assert.deepEqual(Object.fromEntries(found), Object.fromEntries(forms.map((before) => [before, missing])));
});

test("7.29 · a missing path inside a quoted argument of another command is reported", (t) => {
  assert.deepEqual(reported(t, ['- `bash -c "node packages/gone.mjs"`']), ["packages/gone.mjs"]);
});

test("7.29 · with no usage given no storytree command is checked or reported, while a missing path and a missing pnpm script still are", (t) => {
  const root = plant(t, { "CLAUDE.md": "- `storytree nofamily` `storytree arc nope --nope` `packages/nope/x.mjs` `pnpm nope`\n" });
  assert.deepEqual(staleRefs(root, undefined).map(({ name }) => name).sort(), ["packages/nope/x.mjs", "pnpm nope"]);
});

test("7.29 · NOT CHECKED by design: a bare file name with no slash, an absolute path, a home path, a positional word after a command whose usage takes one, and a claim in prose outside code", (t) => {
  assert.deepEqual(
    reported(t, ["- `lint.mjs` `/etc/nope/x` `~/.storytree/nope.json` `storytree workspace anything`", "- The file packages/nope/gone.mjs and pnpm nope and storytree nofamily are claims in prose."]),
    [],
  );
});

test("7.29 · run as a script it prints each note with file:line and 'not failing' and exits 0, and with --when says to run, giving the count of notes", (t) => {
  const root = plant(t, { "CLAUDE.md": "# Guidance\n\n- see `packages/nope/x.mjs`\n" });
  const run = (...args) => spawnSync(process.execPath, ["--import", tsx, script, ...args], { cwd: root, encoding: "utf8" });
  const checked = run();
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /CLAUDE\.md:3/);
  assert.match(checked.stdout, /packages\/nope\/x\.mjs/);
  assert.match(checked.stdout, /not failing/);
  const asked = run("--when");
  assert.equal(asked.status, 0, asked.stderr);
  const decision = JSON.parse(asked.stdout.trim().split("\n").at(-1));
  assert.equal(decision.run, true);
  assert.equal(decision.reason, "1 note, not failing");
});

const cliScript = [
  'const args = process.argv.slice(2);',
  'if (args.length === 1 && args[0] === "--help") console.log("storytree: the command line\\n\\nFamilies:\\n  arc   plan the work\\n  workspace   claim a place\\n\\nOther lines");',
  'else if (args[0] === "arc" && args[1] === "--help") console.log("Usage:\\n  storytree arc list\\n  storytree arc increment show <id> [--json]\\nnot a usage line");',
  'else if (args[0] === "workspace" && args[1] === "--help") console.log("  storytree workspace release <increment>");',
  'else process.exit(2);',
].join("\n");

const cliCheckout = (t, guidance) =>
  plant(t, { "package.json": JSON.stringify({ scripts: { storytree: "node storytree-cli.mjs" } }), "storytree-cli.mjs": cliScript, "CLAUDE.md": `${guidance.join("\n")}\n` });

test("7.29 · the checkout's own storytree script's --help gives the family list and each named family's usage lines, which cliUsage returns", async (t) => {
  const usage = await cliUsage(cliCheckout(t, []), ["arc", "workspace", "nofamily"]);
  assert.deepEqual(usage, {
    families: ["arc", "workspace"],
    lines: { arc: ["storytree arc list", "storytree arc increment show <id> [--json]"], workspace: ["storytree workspace release <increment>"] },
  });
});

test("7.29 · run as a script in a checkout whose storytree script lists its families and usage, it notes an unknown family, command and flag the guidance names, and none of the known ones, with no 'not checked' note", (t) => {
  const root = cliCheckout(t, ["- `storytree arc list` `storytree arc increment show x --json` `storytree workspace release x`", "- `storytree nofamily` `storytree arc nope` `storytree arc list --nope`"]);
  const run = spawnSync(process.execPath, ["--import", tsx, script], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const notes = run.stdout.trim().split("\n");
  assert.equal(notes.length, 3, run.stdout);
  assert.match(notes.find((note) => note.includes("storytree nofamily")) ?? "", /CLAUDE\.md:2 names storytree nofamily: the storytree command line has no such family/);
  assert.match(notes.find((note) => note.includes("storytree arc nope")) ?? "", /CLAUDE\.md:2 names storytree arc nope: no usage line of storytree arc reaches this command/);
  assert.match(notes.find((note) => note.includes("--nope")) ?? "", /CLAUDE\.md:2 names --nope: no usage line reaching storytree arc list lists this flag/);
  assert.doesNotMatch(run.stdout, /were not checked/);
});
