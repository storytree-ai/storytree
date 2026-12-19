import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { connectCloud } from "./provision-worktree.mjs";
import { git, repoPair, script } from "./testing/provision-worktree-fixtures.mjs";

const seam = () => import("./session-outcome.mjs");

test("3.15 · recordOutcome writes the session's outcome, with its error and library, to its own file in the checkout's git folder, and not into the working tree", async (t) => {
  const { recordOutcome } = await seam();
  const { root } = await repoPair(t);
  const outcome = { ok: false, error: "pnpm install failed (exit 1)", library: { reachable: false, error: "storytree settings set library failed (exit 3)" } };
  recordOutcome({ root, session: "session-abc", outcome });
  const file = path.join(root, ".git", "storytree-session-start", "session-abc.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), outcome);
  assert.ok(!(await git(root, "status", "--porcelain")).includes("storytree-session-start"), "the record is no file of the working tree");

  recordOutcome({ root, session: "session-ok", outcome: { ok: true, library: { reachable: true } } });
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, ".git", "storytree-session-start", "session-ok.json"), "utf8")), { ok: true, library: { reachable: true } });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), outcome, "another session's record is left as it was");
});

test("3.15 · recordOutcome records nothing for a run with no session id", async (t) => {
  const { recordOutcome } = await seam();
  const { root } = await repoPair(t);
  for (const session of [undefined, ""]) recordOutcome({ root, session, outcome: { ok: true } });
  assert.equal(existsSync(path.join(root, ".git", "storytree-session-start")), false);
});

test("3.15 · recordOutcome removes the records left more than a day ago, keeps the newer ones and this session's", async (t) => {
  const { recordOutcome } = await seam();
  const { root } = await repoPair(t);
  const folder = path.join(root, ".git", "storytree-session-start");
  mkdirSync(folder, { recursive: true });
  const aged = (name, hours) => {
    const file = path.join(folder, name);
    writeFileSync(file, JSON.stringify({ ok: true }));
    const at = new Date(Date.now() - hours * 60 * 60 * 1000);
    utimesSync(file, at, at);
  };
  aged("stale.json", 25);
  aged("recent.json", 23);
  aged("same-name.json", 48);
  recordOutcome({ root, session: "same-name", outcome: { ok: true } });
  assert.deepEqual(readdirSync(folder).sort(), ["recent.json", "same-name.json"]);
  assert.deepEqual(JSON.parse(readFileSync(path.join(folder, "same-name.json"), "utf8")), { ok: true }, "this run's own record is written fresh");
});

test("3.15 · connectCloud gives the text of the step that failed as why, and no why when the join succeeded or was not needed", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "cloud-why-"));
  const home = mkdtempSync(path.join(tmpdir(), "cloud-why-home-"));
  t.after(async () => {
    await removeTemp(root);
    await removeTemp(home);
  });
  writeFileSync(path.join(root, ".storytree.json"), JSON.stringify({ project: "storytree" }));
  const env = { CLAUDE_CODE_REMOTE: "true", CF_ACCESS_CLIENT_ID: "id" };

  const failing = connectCloud({ root, home, env, run: () => ({ ok: false, code: 3 }) });
  assert.equal(failing.ok, false);
  assert.match(failing.why, /storytree settings set library .* failed \(exit 3\)/);

  const later = connectCloud({ root, home, env, run: (args) => (args[0] === "doctor" ? { ok: false, code: 7 } : { ok: true, code: 0 }) });
  assert.equal(later.ok, false);
  assert.match(later.why, /storytree doctor --join storytree failed \(exit 7\)/, "the step that failed, not the first");

  const joined = connectCloud({ root, home, env, run: () => ({ ok: true, code: 0 }) });
  assert.deepEqual([joined.ok, joined.done, joined.why], [true, true, undefined]);
  const outside = connectCloud({ root, home, env: {}, run: () => ({ ok: true, code: 0 }) });
  assert.deepEqual([outside.ok, outside.done, outside.why], [true, false, undefined]);
});

test("3.15 · outcomeOf says the session failed, with the failed steps' messages joined by a line break in the order install, Node, library join, factory, and library unreachable only when the join failed", async () => {
  const { outcomeOf } = await seam();
  const why = "storytree settings set library failed (exit 3)";
  assert.deepEqual(outcomeOf({ install: "pnpm install failed (exit 1)", node: undefined, joined: undefined, loaded: {} }), { ok: false, error: "pnpm install failed (exit 1)" });
  assert.deepEqual(outcomeOf({ install: undefined, node: "no Node meets >=24.20.0", joined: undefined, loaded: {} }), { ok: false, error: "no Node meets >=24.20.0" });
  assert.deepEqual(outcomeOf({ install: undefined, node: undefined, joined: { ok: false, done: false, why }, loaded: {} }), { ok: false, error: why, library: { reachable: false, error: why } });
  assert.deepEqual(outcomeOf({ install: undefined, node: undefined, joined: undefined, loaded: { ok: false, message: "the factory was not loaded" } }), { ok: false, error: "the factory was not loaded" });
  assert.deepEqual(outcomeOf({ install: undefined, node: undefined, joined: undefined, loaded: { ok: false } }), { ok: false }, "a factory that did not load, with no message: failed, no error text");
  assert.deepEqual(
    outcomeOf({ install: "install failed", node: "node too old", joined: { ok: false, done: false, why }, loaded: { ok: false, message: "factory not loaded" } }),
    { ok: false, error: `install failed\nnode too old\n${why}\nfactory not loaded`, library: { reachable: false, error: why } },
  );
});

test("3.15 · outcomeOf says the session succeeded with no error when every step was well, with the library reachable only when the join ran and reached it", async () => {
  const { outcomeOf } = await seam();
  assert.deepEqual(outcomeOf({ install: undefined, node: undefined, joined: { ok: true, done: true }, loaded: { ok: true } }), { ok: true, library: { reachable: true } });
  assert.deepEqual(outcomeOf({ install: undefined, node: undefined, joined: undefined, loaded: {} }), { ok: true }, "a join that did not run: no library");
  assert.deepEqual(outcomeOf({ install: undefined, node: undefined, joined: { ok: true, done: false }, loaded: {} }), { ok: true }, "a join that was not needed: no library");
});

test("3.15 · sessionOf reads the hook's stdin text for its session_id, and answers nothing for text that is not JSON, has no session_id or has one that is not a string", async () => {
  const { sessionOf } = await seam();
  assert.equal(sessionOf(JSON.stringify({ session_id: "session-abc", cwd: "/work" })), "session-abc");
  for (const text of ["", "not json", "{", "null", "[]", "{}", '{"session_id":5}', '{"session_id":null}', '{"session_id":{"id":"x"}}']) {
    assert.equal(sessionOf(text), undefined, JSON.stringify(text));
  }
});

test("3.15 · recordSession records, for the session the hook's input names, the outcome its steps came to, at the git folder's record for that session", async (t) => {
  const { recordSession } = await seam();
  const { root } = await repoPair(t);
  const why = "storytree settings set library failed (exit 3)";
  const input = (session) => ({ isTTY: undefined, read: () => JSON.stringify({ session_id: session, cwd: root }) });
  const record = (session) => JSON.parse(readFileSync(path.join(root, ".git", "storytree-session-start", `${session}.json`), "utf8"));

  recordSession({ root, stdin: input("session-bad"), install: "pnpm install failed (exit 1)", node: undefined, joined: { ok: false, done: false, why }, loaded: {} });
  assert.deepEqual(record("session-bad"), { ok: false, error: `pnpm install failed (exit 1)\n${why}`, library: { reachable: false, error: why } });

  recordSession({ root, stdin: { isTTY: false, read: input("session-good").read }, install: undefined, node: undefined, joined: { ok: true, done: true }, loaded: { ok: true } });
  assert.deepEqual(record("session-good"), { ok: true, library: { reachable: true } });
  assert.deepEqual(readdirSync(path.join(root, ".git", "storytree-session-start")).sort(), ["session-bad.json", "session-good.json"]);
});

test("3.15 · recordSession records nothing, and never reads the input, when the input is a terminal", async (t) => {
  const { recordSession } = await seam();
  const { root } = await repoPair(t);
  let reads = 0;
  recordSession({ root, stdin: { isTTY: true, read: () => (reads += 1, JSON.stringify({ session_id: "session-tty" })) }, install: undefined, node: undefined, joined: undefined, loaded: {} });
  assert.equal(reads, 0, "a terminal's input is never read");
  assert.equal(existsSync(path.join(root, ".git", "storytree-session-start")), false);
});

test("3.15 · recordSession records nothing, and does not throw, when reading the input throws or the input names no session", async (t) => {
  const { recordSession } = await seam();
  const { root } = await repoPair(t);
  const reads = [
    () => {
      throw new Error("EAGAIN: resource temporarily unavailable, read");
    },
    () => "",
    () => "not json",
    () => JSON.stringify({ cwd: root }),
    () => JSON.stringify({ session_id: 7 }),
  ];
  for (const read of reads) {
    assert.doesNotThrow(() => recordSession({ root, stdin: { isTTY: false, read }, install: undefined, node: undefined, joined: undefined, loaded: {} }));
  }
  assert.equal(existsSync(path.join(root, ".git", "storytree-session-start")), false);
});

test("3.15 · run as the session-start hook on an installed, current worktree, the script records the session its stdin names as ok at the git folder's record, and records nothing when its stdin names none", async (t) => {
  const { root } = await repoPair(t);
  const hook = (input) => spawnSync(process.execPath, [script, "--hook", "--root", root], { input, encoding: "utf8", timeout: 60_000, windowsHide: true });

  const named = hook(JSON.stringify({ session_id: "session-from-stdin", cwd: root }));
  assert.equal(named.status, 0, named.stderr);
  assert.equal(named.stdout, "");
  const file = path.join(root, ".git", "storytree-session-start", "session-from-stdin.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ok: true });

  const bare = await repoPair(t);
  const none = spawnSync(process.execPath, [script, "--hook", "--root", bare.root], { input: JSON.stringify({ cwd: bare.root }), encoding: "utf8", timeout: 60_000, windowsHide: true });
  assert.equal(none.status, 0, none.stderr);
  assert.equal(existsSync(path.join(bare.root, ".git", "storytree-session-start")), false);
});
