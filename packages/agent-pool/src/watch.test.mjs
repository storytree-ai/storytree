import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { removeTemp } from "@storytree/test-waits";

import { codeVersion } from "./queue.mjs";
import { main, RESTART, WATCH_CODE } from "./watch.mjs";
import { versionsAfterEachEdit } from "./testing/code-repo.mjs";
import { at, box, red, handOff } from "./testing/watch-box.mjs";

test("4.10 · a watcher whose code changes between two looks ends with the restart code, starting no fix session, and its keeper starts it again", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1" };
  let version = "tree-a", looks = 0;
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version,
    look: async (pr) => { looks++; return b.looks[pr]; },
    sleep: async () => { version = "tree-b"; b.looks[41] = red; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.equal(looks, 1, "it looked once, on the code it started with");
  assert.equal(b.fixes.length, 0, "no fix session is started after the change");
  assert.match(b.lines.join("\n"), /tree-a → tree-b/);

  const ends = [RESTART, 0, 1], slept = [];
  const kept = await main(["run"], { ...watching, pidFile: join(b.dir, "watch.pid"), sleep: async (ms) => { slept.push(ms); },
    intervalMs: 60_000, loop: async () => ends.shift() });
  assert.equal(kept, 1);
  assert.deepEqual(ends, [], "the loop ran three times");
  assert.deepEqual(slept, [60_000], "only an unexpected end waits before starting again");

  const home = await mkdtemp(join(tmpdir(), "lane-watch-home-"));
  t.after(() => removeTemp(home));
  const repo = join(home, "code", "storytree03");
  await mkdir(join(home, ".storytree"), { recursive: true });
  await writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ checkout: "~/code/storytree03" }));
  const git = (...args) => promisify(execFile)("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  const commit = async (path, text) => {
    await mkdir(join(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), text);
    await git("add", "-A");
    await git("commit", "-qm", path);
  };
  await mkdir(repo, { recursive: true });
  await git("init", "-q");
  await commit("packages/agent-pool/src/watch.mjs", "watcher v1");
  await commit("packages/dev-loop/src/test-runner.mjs", "tests v1");
  const merges = [() => commit("packages/dev-loop/src/test-runner.mjs", "tests v2"),
    () => commit("packages/agent-pool/src/watch.mjs", "watcher v2")];
  looks = 0;
  b.looks[41] = { state: "pending", head: "h1" };
  const { codeVersion: _, ...unpinned } = watching;
  assert.equal(await main(["watch"], { ...unpinned, home,
    sleep: async () => { assert.ok(merges.length, "it restarts once its own code changes"); await merges.shift()(); } }), RESTART);
  assert.equal(looks, 2, "the test runner changed: it looked again; then its own code changed: it restarted");

  await commit("packages/claude-code-mod/src/index.mjs", "mod v1");
  await commit("packages/library/src/index.ts", "library v1");
  const packageMerges = [() => commit("packages/library/src/index.ts", "library v2"),
    () => commit("packages/claude-code-mod/src/index.mjs", "mod v2")];
  looks = 0;
  assert.equal(await main(["watch"], { ...unpinned, home,
    sleep: async () => { assert.ok(packageMerges.length, "it restarts once a package it loads at start changes"); await packageMerges.shift()(); } }), RESTART);
  assert.equal(looks, 2, "the library changed: it looked again; then a package it loads at start changed: it restarted");

  looks = 0;
  const configured = [() => writeFile(join(home, ".storytree", "agent-pool.json"), JSON.stringify({ checkout: "~/code/storytree03", watcher: { fixesPerRed: 3 } }))];
  assert.equal(await main(["watch"], { ...unpinned, home,
    sleep: async () => { assert.ok(configured.length, "it restarts once its configuration changes"); await configured.shift()(); } }), RESTART);
  assert.equal(looks, 1, "its configuration changed: it restarted");
});

test("4.42 · the look loop reads main's changes to the secret-check exemptions list once an hour, not on every look", async (t) => {
  const b = await box(t);
  let version = "tree-a", laps = 0;
  const read = [], told = [];
  const watching = { ...b.options, loopPidFile: join(b.dir, "watch-loop.pid"), pid: 7, argsOf: async () => "",
    codeVersion: async () => version,
    readExemptions: async () => { read.push(b.options.now()); return [{ sha: "a1", at: "2026-10-27T00:00:00Z", pr: "7", by: "someone", added: ["x.test.ts"], removed: [] }]; },
    exemptionRecorded: async (about) => told.some((fyi) => fyi.about === about),
    recordExemption: async (fyi) => { told.push(fyi); },
    sleep: async () => { b.tick(20 * 60_000); if (++laps === 6) version = "tree-b"; } };
  assert.equal(await main(["watch"], watching), RESTART);
  assert.deepEqual(read.map((when) => (when - at) / 60_000), [0, 60], "read at its first look and an hour later");
  assert.equal(told.length, 1, "the change is told once");
});

test("4.10 · an edit to any module the watcher is built from changes the code version its look loop compares, so it restarts", async (t) => {
  const edits = await versionsAfterEachEdit(t, ["watch.mjs", "watch-github.mjs", "watch-handoffs.mjs", "watch-briefs.mjs", "watch-once.mjs", "started-directly.mjs"], (repo) => codeVersion({ repo, paths: WATCH_CODE }));
  for (const { name, before, after } of edits) {
    assert.ok(before, `${name}: the watcher's code is read`);
    assert.notEqual(after, before, `${name}: editing it changes the version`);
  }
});

test("4.10 · every module watch.mjs imports, directly or through another, its own or one another workspace package loads as it starts, is named in WATCH_CODE", async () => {
  const src = dirname(fileURLToPath(import.meta.url));
  const reached = new Set([join(src, "watch.mjs")]);
  for (const file of reached) {
    const text = await readFile(file, "utf8");
    for (const [, path] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^import\s+)["'](\.{1,2}\/[^"']+)["']/gm)) reached.add(join(dirname(file), path));
    for (const [, name] of text.matchAll(/^(?:(?:import|export)\b(?!\s+type\b)[^"';]*?\bfrom\s*|import\s+)["']([^."'][^"']*)["']/gm)) {
      const at = import.meta.resolve(name);
      if (at.startsWith("file:") && !at.includes("/node_modules/")) reached.add(fileURLToPath(at));
    }
  }
  const paths = [...reached].map((file) => relative(resolve(src, "../../.."), file).replaceAll("\\", "/"));
  assert.ok(["packages/agent-pool/src/queue.mjs", "packages/agent-pool/src/watch-briefs.mjs", "packages/claude-code-mod/src/index.mjs"].every((path) => paths.includes(path)), `the walk followed watch.mjs's imports and theirs: ${paths}`);
  const unlisted = paths.filter((path) => !WATCH_CODE.includes(path)).sort();
  assert.deepEqual(unlisted, [], `WATCH_CODE leaves out ${unlisted.join(", ")}`);
});
