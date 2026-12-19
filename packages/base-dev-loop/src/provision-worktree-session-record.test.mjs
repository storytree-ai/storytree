import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import * as provisionWorktree from "./provision-worktree.mjs";
import { git, repoPair } from "./testing/provision-worktree-fixtures.mjs";

test("3.15 · recordOutcome writes the session's outcome, with its error and library, to its own file in the checkout's git folder, and not into the working tree", async (t) => {
  const { root } = await repoPair(t);
  const outcome = { ok: false, error: "pnpm install failed (exit 1)", library: { reachable: false, error: "storytree settings set library failed (exit 3)" } };
  provisionWorktree.recordOutcome({ root, session: "session-abc", outcome });
  const file = path.join(root, ".git", "storytree-session-start", "session-abc.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), outcome);
  assert.ok(!(await git(root, "status", "--porcelain")).includes("storytree-session-start"), "the record is no file of the working tree");

  provisionWorktree.recordOutcome({ root, session: "session-ok", outcome: { ok: true, library: { reachable: true } } });
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, ".git", "storytree-session-start", "session-ok.json"), "utf8")), { ok: true, library: { reachable: true } });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), outcome, "another session's record is left as it was");
});

test("3.15 · recordOutcome records nothing for a run with no session id", async (t) => {
  const { root } = await repoPair(t);
  for (const session of [undefined, ""]) provisionWorktree.recordOutcome({ root, session, outcome: { ok: true } });
  assert.equal(existsSync(path.join(root, ".git", "storytree-session-start")), false);
});

test("3.15 · recordOutcome removes the records left more than a day ago, keeps the newer ones and this session's", async (t) => {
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
  provisionWorktree.recordOutcome({ root, session: "same-name", outcome: { ok: true } });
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

  const failing = provisionWorktree.connectCloud({ root, home, env, run: () => ({ ok: false, code: 3 }) });
  assert.equal(failing.ok, false);
  assert.match(failing.why, /storytree settings set library .* failed \(exit 3\)/);

  const later = provisionWorktree.connectCloud({ root, home, env, run: (args) => (args[0] === "doctor" ? { ok: false, code: 7 } : { ok: true, code: 0 }) });
  assert.equal(later.ok, false);
  assert.match(later.why, /storytree doctor --join storytree failed \(exit 7\)/, "the step that failed, not the first");

  const joined = provisionWorktree.connectCloud({ root, home, env, run: () => ({ ok: true, code: 0 }) });
  assert.deepEqual([joined.ok, joined.done, joined.why], [true, true, undefined]);
  const outside = provisionWorktree.connectCloud({ root, home, env: {}, run: () => ({ ok: true, code: 0 }) });
  assert.deepEqual([outside.ok, outside.done, outside.why], [true, false, undefined]);
});
