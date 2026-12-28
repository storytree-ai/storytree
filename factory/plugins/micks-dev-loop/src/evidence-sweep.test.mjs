import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { GITHUB_REMOTES } from "@storytree/project-and-caller/testing/github-remotes";

import { reach } from "./reach.mjs";
import { removeTemp, storytree } from "./testing.mjs";
import { applySweep, mergedBranches, sweepBucket, sweepPlan } from "./evidence-sweep.mjs";
import * as sweep from "./evidence-sweep.mjs";
import { evidenceBucket } from "./evidence-bucket.mjs";

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function repository(t) {
  const root = mkdtempSync(path.join(tmpdir(), "evidence-sweep-"));
  t.after(() => removeTemp(root));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "user.name", "test");
  git(root, "config", "core.autocrlf", "false");
  write(root, "README.md", "readme\n");
  git(root, "add", "-A");
  git(root, "commit", "-qm", "start");
  return root;
}

function pullRequest(root, number, branch, files) {
  git(root, "checkout", "-qb", branch);
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  git(root, "add", "-A");
  git(root, "commit", "-qm", `work on ${branch}`);
  git(root, "checkout", "-q", "main");
  git(root, "merge", "-q", "--no-ff", "-m", `Merge pull request #${number} from storytree-ai/${branch}`, branch);
}

function onMain(root, files) {
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  git(root, "add", "-A");
  git(root, "commit", "-qm", "straight onto main");
}

const increment = (id, fields = {}) => ({ id, fields: { title: id, ...fields } });

test("10.1 · a recording goes only when every arc it was made for has closed and nothing active names it; --apply deletes it and links its last copy from its folder's README", (t) => {
  const root = repository(t);
  pullRequest(root, 11, "claude/increment-aaaaaaaaaaaa-1", {
    "packages/web/evidence/done/clip.webm": "clip",
    "packages/web/evidence/done/trace.json.gz": "trace",
    "packages/web/evidence/done/README.md": "# Done\n\nWatch [the clip](clip.webm).\n",
    "packages/web/evidence/seeded/seed.json.gz": "seed",
  });
  pullRequest(root, 12, "claude/increment-bbbbbbbbbbbb-1", { "packages/web/evidence/live/clip.webm": "live" });
  pullRequest(root, 13, "claude/increment-aaaaaaaaaaaa-2", { "packages/web/evidence/named/clip.webm": "named" });
  pullRequest(root, 14, "feature/by-number", { "packages/web/evidence/numbered/clip.webm": "numbered" });
  pullRequest(root, 15, "claude/increment-aaaaaaaaaaaa-3", { "packages/web/evidence/redone/clip.webm": "first" });
  pullRequest(root, 16, "claude/increment-bbbbbbbbbbbb-2", { "packages/web/evidence/redone/clip.webm": "second" });
  pullRequest(root, 17, "claude/increment-aaaaaaaaaaaa-4", {
    "packages/web/evidence/read/input-clip.webm": "input",
    "packages/web/src/reads.ts": "export const clip = \"input-clip.webm\";\n",
    "packages/web/src/fixture.test.ts": "export const other = \"packages/web/evidence/other/trace.json.gz\";\n",
  });
  onMain(root, { "packages/web/evidence/stray/clip.webm": "stray" });

  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [increment("increment_aaaaaaaaaaaa"), increment("increment_cccccccccccc", { outcome: { disposition: "landed", pr: "#14" } })] },
    { arc: { id: "arc_live" }, state: "active", increments: [
      increment("increment_bbbbbbbbbbbb"),
      increment("increment_dddddddddddd", { body: "Compare against packages/web/evidence/named/clip.webm before redoing it." }),
    ] },
  ];
  const plan = sweepPlan(root, arcs);
  assert.deepEqual(plan.go.map((one) => one.file), [
    "packages/web/evidence/done/clip.webm",
    "packages/web/evidence/done/trace.json.gz",
    "packages/web/evidence/numbered/clip.webm",
  ]);
  assert.deepEqual(plan.go[2].arcs, ["arc_closed"]);
  assert.deepEqual(plan.go[2].prs, ["14"]);
  const kept = Object.fromEntries(plan.keep.map((one) => [one.file, one.why]));
  assert.match(kept["packages/web/evidence/live/clip.webm"], /arc_live is active/);
  assert.match(kept["packages/web/evidence/named/clip.webm"], /increment_dddddddddddd names it/);
  assert.match(kept["packages/web/evidence/redone/clip.webm"], /arc_live is active/);
  assert.match(kept["packages/web/evidence/read/input-clip.webm"], /packages\/web\/src\/reads\.ts reads it/);
  assert.match(kept["packages/web/evidence/stray/clip.webm"], /no pull request/);
  assert.equal(kept["packages/web/evidence/seeded/seed.json.gz"], undefined, "a seed is an input, never a recording");

  const commit = git(root, "rev-parse", "HEAD");
  applySweep(root, plan, { commit, date: "2026-10-23", repository: "https://github.com/storytree-ai/storytree" });
  for (const one of plan.go) assert.equal(existsSync(path.join(root, one.file)), false, one.file);
  assert.equal(existsSync(path.join(root, "packages/web/evidence/live/clip.webm")), true);
  const last = (file) => `https://github.com/storytree-ai/storytree/blob/${commit}/${file}`;
  const readme = readFileSync(path.join(root, "packages/web/evidence/done/README.md"), "utf8");
  assert.ok(readme.includes(`Watch [the clip](${last("packages/web/evidence/done/clip.webm")}).`), readme);
  assert.ok(readme.includes(`Removed from \`main\` on 2026-10-23, its arc closed (ADR-1123): [clip.webm](${last("packages/web/evidence/done/clip.webm")}), [trace.json.gz](${last("packages/web/evidence/done/trace.json.gz")}).`), readme);
  assert.ok(readFileSync(path.join(root, "packages/web/evidence/numbered/README.md"), "utf8").includes(`[clip.webm](${last("packages/web/evidence/numbered/clip.webm")})`));
  assert.deepEqual(git(root, "status", "--porcelain").split("\n").sort(), [
    "A  packages/web/evidence/numbered/README.md",
    "D  packages/web/evidence/done/clip.webm",
    "D  packages/web/evidence/done/trace.json.gz",
    "D  packages/web/evidence/numbered/clip.webm",
    "M  packages/web/evidence/done/README.md",
  ], "the sweep is staged, ready to commit");
});

test("10.2 · a closed arc's screenshot goes as its recordings do, an input a build or script reads stays, and --apply repoints every Markdown link to it at its last copy", (t) => {
  const root = repository(t);
  pullRequest(root, 21, "claude/increment-aaaaaaaaaaaa-1", {
    "packages/web/evidence/done/after.png": "after",
    "packages/web/evidence/done/README.md": "# Done\n\n![After](after.png)\n\nSee [the before](./sub/before.png).\n",
    "packages/web/evidence/done/sub/before.png": "before",
    "packages/web/evidence/short/short-poster.png": "poster",
    "packages/web/src/claims.ts": "export const SHORTS = [{ poster: \"short-poster.png\" }];\n",
    "packages/web/evidence/short/frames/walk-1.png": "frame",
    "docs/notes.md": "![shot](../packages/web/evidence/done/after.png) and [kept](../packages/web/evidence/short/short-poster.png)\n",
    "docs/query.md": "![state [wide](../packages/web/evidence/done/after.png) and [part](../packages/web/evidence/done/after.png?raw=1#top)\n",
  });
  pullRequest(root, 22, "claude/increment-bbbbbbbbbbbb-1", { "packages/web/evidence/live/shot.png": "live" });

  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [increment("increment_aaaaaaaaaaaa")] },
    { arc: { id: "arc_live" }, state: "active", increments: [increment("increment_bbbbbbbbbbbb")] },
  ];
  const plan = sweepPlan(root, arcs, { inputs: ["packages/web/evidence/short/frames/"] });
  assert.deepEqual(plan.go.map((one) => one.file), ["packages/web/evidence/done/after.png", "packages/web/evidence/done/sub/before.png"]);
  const kept = Object.fromEntries(plan.keep.map((one) => [one.file, one.why]));
  assert.match(kept["packages/web/evidence/short/short-poster.png"], /packages\/web\/src\/claims\.ts reads it/);
  assert.match(kept["packages/web/evidence/short/frames/walk-1.png"], /input/);
  assert.match(kept["packages/web/evidence/live/shot.png"], /arc_live is active/);

  const commit = git(root, "rev-parse", "HEAD");
  applySweep(root, plan, { commit, date: "2026-10-23", repository: "https://github.com/storytree-ai/storytree" });
  const raw = (file) => `https://github.com/storytree-ai/storytree/raw/${commit}/${file}`;
  const blob = (file) => `https://github.com/storytree-ai/storytree/blob/${commit}/${file}`;
  const readme = readFileSync(path.join(root, "packages/web/evidence/done/README.md"), "utf8");
  assert.ok(readme.includes(`![After](${raw("packages/web/evidence/done/after.png")})`), readme);
  assert.ok(readme.includes(`[the before](${blob("packages/web/evidence/done/sub/before.png")})`), readme);
  const notes = readFileSync(path.join(root, "docs/notes.md"), "utf8");
  assert.equal(notes, `![shot](${raw("packages/web/evidence/done/after.png")}) and [kept](../packages/web/evidence/short/short-poster.png)\n`);
  assert.equal(readFileSync(path.join(root, "docs/query.md"), "utf8"), `![state [wide](${raw("packages/web/evidence/done/after.png")}) and [part](${blob("packages/web/evidence/done/after.png")})\n`);
  assert.equal(existsSync(path.join(root, "packages/web/evidence/done/after.png")), false);
  assert.equal(existsSync(path.join(root, "packages/web/evidence/short/short-poster.png")), true);
  assert.ok(git(root, "status", "--porcelain").split("\n").includes("M  docs/notes.md"), "a repointed Markdown file is staged with the deletions");
});

test("10.3 · a closed increment that names a closed arc's evidence does not keep it; an open one on an active arc still does", (t) => {
  const root = repository(t);
  pullRequest(root, 31, "claude/increment-aaaaaaaaaaaa-1", {
    "packages/web/evidence/told/still-01.png": "told",
    "packages/web/evidence/wanted/still-02.png": "wanted",
  });

  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [increment("increment_aaaaaaaaaaaa", { status: "closed" })] },
    { arc: { id: "arc_live" }, state: "active", increments: [
      increment("increment_cccccccccccc", { status: "closed", body: "The sweep would take packages/web/evidence/told/ once it runs." }),
      increment("increment_dddddddddddd", { status: "proposal", body: "Compare against packages/web/evidence/wanted/still-02.png." }),
    ] },
  ];
  const plan = sweepPlan(root, arcs);
  assert.deepEqual(plan.go.map((one) => one.file), ["packages/web/evidence/told/still-01.png"]);
  const kept = Object.fromEntries(plan.keep.map((one) => [one.file, one.why]));
  assert.match(kept["packages/web/evidence/wanted/still-02.png"], /increment_dddddddddddd names it/);
});

test("10.4 · storytree's command line mounts this plugin's evidence sweep, run in the checkout it is called from, and a sweep that fails is refused with what it said", async (t) => {
  const { standIn } = await reach(storytree, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const factory = fileURLToPath(new URL("../../..", import.meta.url));
  const composition = standIn({ parts: [], owners: [], graph: {} }, "verbs", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(composition.failed, {});
  const family = composition.parts.flat().find(({ name }) => name === "evidence");
  assert.deepEqual(family.verbs.map(({ command }) => command.name), ["sweep", "upload"]);
  assert.deepEqual(Object.keys(family.verbs[0].inputs), ["apply"]);
  assert.deepEqual(Object.keys(family.verbs[1].inputs), ["files", "pr", "increment", "under", "readme"]);
  const outside = mkdtempSync(path.join(tmpdir(), "evidence-verb-"));
  t.after(() => removeTemp(outside));
  await assert.rejects(family.verbs[0].act({ apply: true }, { folder: outside }), /not a git repository/);
  await assert.rejects(family.verbs[1].act({ files: ["a.png"], pr: "seven" }, { folder: outside }), /pull request's number/);
  await assert.rejects(family.verbs[1].act({ files: ["a.png"], increment: "ef9a5b099b1d" }, { folder: outside }), /increment's id/);
});

test("10.8 · the bucket sweep reads each pull request's branch from main's merges", (t) => {
  const root = repository(t);
  pullRequest(root, 41, "claude/increment-aaaaaaaaaaaa-1", { "a.txt": "a" });
  pullRequest(root, 42, "feature/two", { "b.txt": "b" });
  onMain(root, { "c.txt": "c" });
  assert.deepEqual([...mergedBranches(root)].sort(), [["41", "claude/increment-aaaaaaaaaaaa-1"], ["42", "feature/two"]]);
});

test("10.7 · the sweep deletes a closed arc's pull-request folders from the bucket only under --apply, and sends nothing where the uploader's key is not", async (t) => {
  const root = repository(t);
  pullRequest(root, 31, "claude/increment-aaaaaaaaaaaa-1", { "a.txt": "a" });
  pullRequest(root, 32, "claude/increment-bbbbbbbbbbbb-1", { "b.txt": "b" });
  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [increment("increment_aaaaaaaaaaaa", { status: "closed" })] },
    { arc: { id: "arc_live" }, state: "active", increments: [increment("increment_bbbbbbbbbbbb", { status: "closed" })] },
  ];
  const key = path.join(root, "uploader.json");
  writeFileSync(key, JSON.stringify({ project_id: "demo-project-1" }));
  const calls = [];
  const run = async (command, args) => (calls.push(args.slice(2)), args.includes("ls") ? "gs://demo-project-1-evidence/31/\ngs://demo-project-1-evidence/32/\n" : "");
  const bucket = evidenceBucket({ key, gcloud: "gcloud", run });

  const said = [];
  await sweepBucket(root, arcs, { key, bucket, log: (line) => said.push(line) });
  assert.deepEqual(calls, [["storage", "ls", "gs://demo-project-1-evidence/"]], "a sweep without --apply deletes nothing");
  assert.ok(said.includes("go    gs://demo-project-1-evidence/31/  (arc_closed closed)"), said.join("\n"));
  assert.ok(said.includes("keep  gs://demo-project-1-evidence/32/  (arc_live is active)"), said.join("\n"));

  calls.length = 0;
  await sweepBucket(root, arcs, { apply: true, key, bucket, log: () => {} });
  assert.deepEqual(calls.at(-1), ["storage", "rm", "--recursive", "gs://demo-project-1-evidence/31/"]);
  assert.equal(calls.filter((args) => args.includes("rm")).length, 1);

  calls.length = 0;
  said.length = 0;
  await sweepBucket(root, arcs, { apply: true, key: path.join(root, "absent.json"), bucket, log: (line) => said.push(line) });
  assert.deepEqual(calls, []);
  assert.match(said.join("\n"), /evidence bucket was not swept: no uploader key/);
});

test("10.7 · the bucket sweep asks GitHub about a pull request main's merges do not name, keeps it while open or unreadable, and maps a closed one by its branch", async (t) => {
  const root = repository(t);
  pullRequest(root, 31, "claude/increment-aaaaaaaaaaaa-1", { "a.txt": "a" });
  const arcs = [
    { arc: { id: "arc_closed" }, state: "closed", increments: [increment("increment_aaaaaaaaaaaa", { status: "closed", outcome: { pr: "33" } })] },
    { arc: { id: "arc_live" }, state: "active", increments: [increment("increment_bbbbbbbbbbbb", { status: "proposal" })] },
  ];
  const key = path.join(root, "uploader.json");
  writeFileSync(key, JSON.stringify({ project_id: "demo-project-1" }));
  const run = async (command, args) => (args.includes("ls") ? ["31", "33", "34", "35"].map((pr) => `gs://demo-project-1-evidence/${pr}/`).join("\n") + "\n" : "");
  const bucket = evidenceBucket({ key, gcloud: "gcloud", run });
  const github = { "33": { state: "OPEN", headRefName: "feature/y" }, "35": { state: "CLOSED", headRefName: "claude/increment-bbbbbbbbbbbb-1" } };
  const asked = [];
  const gh = (cwd, args) => {
    asked.push([cwd, ...args]);
    if (github[args[2]] === undefined) throw new Error("gh: no pull request");
    return JSON.stringify(github[args[2]]);
  };

  git(root, "remote", "add", "origin", "git@github.com:storytree-ai/storytree.git");
  const said = [];
  await sweepBucket(root, arcs, { key, bucket, log: (line) => said.push(line), gh });
  assert.deepEqual(asked.map((one) => one[3]), ["33", "34", "35"], "31 is merged on main, so GitHub is not asked about it");
  assert.deepEqual(asked[0], [root, "pr", "view", "33", "--json", "state,headRefName", "-R", "https://github.com/storytree-ai/storytree"]);
  assert.ok(said.includes("go    gs://demo-project-1-evidence/31/  (arc_closed closed)"), said.join("\n"));
  assert.ok(said.includes("keep  gs://demo-project-1-evidence/33/  (#33 is open)"), said.join("\n"));
  assert.ok(said.includes("keep  gs://demo-project-1-evidence/34/  (#34's state could not be read)"), said.join("\n"));
  assert.ok(said.includes("keep  gs://demo-project-1-evidence/35/  (arc_live is active)"), said.join("\n"));
});

test("10.2 · githubAddressOf gives every row of the shared GitHub remotes table its repository's https address, or none", () => {
  for (const row of GITHUB_REMOTES) {
    const said = JSON.stringify(row.remote.slice(0, 80));
    const started = performance.now();
    const address = sweep.githubAddressOf(row.remote);
    const took = performance.now() - started;
    assert.equal(address, row.repository === undefined ? undefined : `https://github.com/${row.repository.owner}/${row.repository.name}`, said);
    if (row.withinMs !== undefined) assert.ok(took < row.withinMs, `${said} took ${took}ms, over ${row.withinMs}ms`);
  }
});

test("10.2 · --apply's repository address is the origin's GitHub https address whether it is plain, aliased or https, and an origin that is no GitHub repository is refused naming it", (t) => {
  const origins = [
    ["git@github.com:storytree-ai/storytree.git", "https://github.com/storytree-ai/storytree"],
    ["git@github.com-storytree:storytree-ai/storytree.git", "https://github.com/storytree-ai/storytree"],
    ["https://github.com/storytree-ai/storytree.git", "https://github.com/storytree-ai/storytree"],
  ];
  for (const [origin, address] of origins) {
    const root = repository(t);
    git(root, "remote", "add", "origin", origin);
    assert.equal(sweep.repositoryOf(root), address, origin);
  }
  for (const origin of ["https://gitlab.com/storytree-ai/storytree.git", "/srv/git/storytree.git"]) {
    const root = repository(t);
    git(root, "remote", "add", "origin", origin);
    assert.throws(() => sweep.repositoryOf(root), new Error(`not a GitHub repository URL: ${origin}`));
  }
});
