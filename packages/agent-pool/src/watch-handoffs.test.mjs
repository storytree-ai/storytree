import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { countEngines } from "./queue.mjs";
import { adoptRequests, boxDefaults, ensureWatcher, hand, handOver, handThroughLibrary, main, remoteCommand, watchOnce } from "./watch.mjs";
import { at, minutes, SESSION, box, pull, view, red, handOff, saved } from "./testing/watch-box.mjs";
import { VIEW } from "./watch-handoffs.mjs";

test("4.1 · a handed-over pull request that merges closes its increment, releases its session's claims and is forgotten", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 merged"],
    ["arc", "increment", "close", "increment_one", "--disposition", "landed", "--pr", "41"],
    ["workspace", "let-go", "41", "--reason", "PR #41 merged; released by the watcher", "--merged"],
  ]);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is forgotten");
  assert.equal(b.fixes.length, 0);

  await handOff(b, 42, "increment_two");
  b.looks[42] = { state: "merged", head: "h1" };
  b.options.storytree = async (args) => { if (args[2] === "close") throw new Error("increment_two is already closed"); return ""; };
  await watchOnce(b.options);
  assert.deepEqual(await readdir(b.dir), [], "a close the library refuses is said once, not retried forever");
  assert.ok(b.lines.some((line) => line.includes("refused: increment_two is already closed")));
});

test("4.4 · a hand-off on disk survives a watcher restart, and handing back keeps its fix count", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1);
  await watchOnce({ ...b.options });
  assert.equal(b.fixes.length, 1, "the running fix session is still counted");
  await handOff(b);
  assert.equal((await saved(b)).fixes.length, 1, "handed back, its fix count stands");
  b.live.clear();
  await watchOnce({ ...b.options });
  assert.equal(b.fixes.length, 2);
  assert.equal(b.fixes[1].n, 2);
});

test("4.5 · a hand-off parks the increment on an event wait and starts the watcher only when none runs; the watcher is no engine", async (t) => {
  const b = await box(t);
  let started = 0;
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: SESSION, startWatcher: async () => { started++; } });
  assert.equal(b.calls.length, 1);
  assert.deepEqual(b.calls[0].slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "event"]);
  assert.match(b.calls[0][7], /PR #41/);
  assert.deepEqual(b.calls[0].slice(8), ["--check-back", minutes(3 * 24 * 60).slice(0, 10)], "an event wait needs its check-back day");
  assert.equal(started, 1);
  const record = await saved(b);
  assert.equal(record.pr, 41); assert.equal(record.increment, "increment_one"); assert.equal(record.session, SESSION);
  assert.equal(record.handedAt, minutes(0));

  const pidFile = join(b.dir, "watch.pid"), spawned = [];
  const procs = { 7: "node /repo/packages/agent-pool/src/watch.mjs run", 8: "vim notes" };
  const start = (pid) => ensureWatcher({ pidFile, argsOf: async (p) => procs[p] ?? "", spawn: async () => { spawned.push(pid); return pid; } });
  await writeFile(pidFile, "7\n");
  assert.equal(await start(9), false, "a live watcher holds the pid file");
  await writeFile(pidFile, "8\n");
  assert.equal(await start(9), true, "a reused pid does not");
  assert.deepEqual(spawned, [9]);
  assert.equal(countEngines(`  7     1 ${procs[7]}`), 0, "it takes no engine slot");
});

test("4.7 · a session on any machine hands over: on the box directly, elsewhere over ssh with its own session id, refusing plainly when the watcher is out of reach", async () => {
  const handed = [], sshed = [];
  const local = async (args) => { handed.push(args); };
  const ok = async (args) => { sshed.push(args); return "PR #41 handed to the watcher\nClose out with: pnpm storytree session close-out --safe yes --why \"PR #41 open and green, handed to the watcher\"\n"; };
  assert.equal((await handOver({ pr: 41, increment: "increment_one", session: SESSION, onBox: true, local, remote: ok })).code, 0);
  assert.deepEqual(handed, [["hand", "41", "increment_one", "--session", SESSION]]);
  assert.equal(sshed.length, 0, "the box hands over without ssh");

  const away = await handOver({ pr: 41, increment: "increment_one", session: SESSION, onBox: false, local, remote: ok });
  assert.equal(away.code, 0);
  assert.deepEqual(sshed, [["hand", "41", "increment_one", "--session", SESSION]], "the laptop's own session id travels, so the watcher releases its claims");
  assert.equal(away.lines.join("\n").match(/close-out --safe yes/g)?.length, 1, "the box's own words are relayed, with the close-out line said once");

  const down = await handOver({ pr: 41, increment: "increment_one", session: SESSION, onBox: false, local,
    remote: async () => { throw new Error("ssh: connect to host box port 22: Connection timed out"); } });
  assert.equal(down.code, 1);
  assert.match(down.lines.join("\n"), /could not reach the pool's watcher.*Connection timed out/s);
  assert.match(down.lines.join("\n"), /wait for the merge yourself/i, "the session falls back to landing it itself");

  const nobody = await handOver({ pr: 41, increment: "increment_one", session: "", onBox: false, local, remote: ok });
  assert.equal(nobody.code, 1, "with no session id the watcher could not release the session's claims");
  assert.equal(sshed.length, 1);
});

test("4.30 · a session ssh cannot reach the box from hands over through the library, and the box's watcher takes it once", async (t) => {
  const written = [];
  const library = async (args) => { written.push(args); return args[1] === "hold" ? "Held for PR #41 until it merges or closes: increment_one." : ""; };
  const noSsh = async () => { throw new Error("spawn ssh ENOENT"); };
  const away = await handOver({ pr: 41, increment: "increment_one", session: SESSION, keepOpen: true, onBox: false, local: async () => {}, remote: noSsh,
    library: (request) => handThroughLibrary({ ...request, branch: "claude/pr-41", storytree: library, now: () => at }) });
  assert.equal(away.code, 0, "a cloud session with no ssh still hands over");
  assert.match(away.lines.join("\n"), /through the library/);
  assert.match(away.lines.join("\n"), /close-out --safe yes/);
  assert.deepEqual(written[0].slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "event"]);
  assert.deepEqual(written[0].slice(8), ["--check-back", minutes(3 * 24 * 60).slice(0, 10)]);
  assert.deepEqual(written[1], ["workspace", "hold", "41", "--holder", SESSION, "--branch", "claude/pr-41", "--increment", "increment_one"],
    "its claims are held for the pull request before the session closes out");

  const b = await box(t);
  const waits = ["2 waits for you or an outside event:",
    `  - event  ${written[0][7]} — increment_one  The one, on arc_a  An arc; check back 2026-10-13`,
    "  - event  PR #40 is open and green and handed to the pool's watcher, which closes this on its merge or starts a fix session on a red. — increment_zero  The zero, on arc_a  An arc; check back 2026-10-13",
    ""].join("\n");
  b.options.storytree = async (args) => { b.calls.push(args); return args[1] === "waits" ? waits : ""; };
  await adoptRequests(b.options);
  const record = await saved(b);
  assert.equal(record.increment, "increment_one"); assert.equal(record.session, SESSION); assert.equal(record.keepOpen, true);
  assert.deepEqual(await readdir(b.dir), ["41.json"], "a wait the box's own hand-over wrote is not a request");
  b.tick(60_000);
  await adoptRequests(b.options);
  assert.equal((await saved(b)).handedAt, minutes(0), "a request already taken is not taken again");

  b.looks[41] = { state: "merged", head: "h1" };
  b.calls.length = 0;
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, , verb]) => verb === "close"), "kept open, as the session asked");
  assert.ok(b.calls.some(([, verb, pr]) => verb === "let-go" && pr === "41"));

  const closedCalls = [];
  const closed = await handOver({ pr: 42, increment: "increment_two", session: SESSION, onBox: false, local: async () => {}, remote: noSsh,
    library: (request) => handThroughLibrary({ ...request, branch: "claude/pr-42", head: "42".repeat(20), now: () => at,
      storytree: async (args) => { closedCalls.push(args); if (args[0] === "health") return ""; throw new Error("increment_two is closed, and waits for nothing"); } }) });
  assert.equal(closed.code, 1);
  assert.match(closed.lines.join("\n"), /waits for nothing.*wait for the merge yourself/is, "a request the library refuses falls back to landing it yourself");
  assert.deepEqual(closedCalls.map((args) => args.slice(0, 4)), [["health", "contracts", "increment_two", "--commit"], ["arc", "increment", "wait", "increment_two"]]);
  assert.equal(closedCalls[0][4], "42".repeat(20));
});

test("4.45 · on MERGED the watcher lets go of a pull request's claims as a merge, keep-open or not, so its increment's pending plan changes are applied first; a pull request closed unmerged is let go as no merge", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  await hand({ ...b.options, pr: 42, increment: "increment_two", session: SESSION, keepOpen: true, startWatcher: async () => {} });
  await handOff(b, 43, "increment_three");
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h1" };
  b.looks[42] = { state: "merged", head: "h1" };
  b.looks[43] = { state: "closed", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "let-go"), [
    ["workspace", "let-go", "41", "--reason", "PR #41 merged; released by the watcher", "--merged"],
    ["workspace", "let-go", "42", "--reason", "PR #42 merged; released by the watcher", "--merged"],
    ["workspace", "let-go", "43", "--reason", "PR #43 closed without merging; released by the watcher"],
  ]);
});

test("4.47 · on MERGED a pull request handed over to keep its increment open clears its event wait marked with that pull request, so the increment's wait for the owner is listed for reading again; a merge that closes the increment marks nothing", async (t) => {
  const b = await box(t);
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: SESSION, keepOpen: true, startWatcher: async () => {} });
  await handOff(b, 42, "increment_two");
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h1" };
  b.looks[42] = { state: "merged", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, , verb]) => verb === "unwait"), [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--merged", "41"],
    ["arc", "increment", "unwait", "increment_two", "--for", "event", "--reason", "PR #42 merged"],
  ]);
});

test("4.11 · a pull request handed over to keep its increment open is watched and fixed, and on MERGED leaves the increment open", async (t) => {
  const b = await box(t);
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: SESSION, keepOpen: true, startWatcher: async () => {} });
  assert.doesNotMatch(b.calls[0][7], /closes this/, "its wait does not promise to close the increment");
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.match(b.fixes[0].brief, /watch\.mjs hand 41 increment_one --keep-open/, "the fix session hands it back keeping it open");
  b.live.clear();
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--merged", "41"],
    ["workspace", "let-go", "41", "--reason", "PR #41 merged; released by the watcher", "--merged"],
  ], "no close");
  assert.match(b.lines.at(-1), /PR #41 merged: increment_one stays open/);
  assert.deepEqual(await readdir(b.dir), []);

  const handed = [];
  await handOver({ pr: 43, increment: "increment_one", session: SESSION, keepOpen: true, onBox: false, local: async () => {},
    remote: async (args) => { handed.push(args); return ""; } });
  assert.deepEqual(handed, [["hand", "43", "increment_one", "--session", SESSION, "--keep-open"]], "the flag travels over ssh");
  const outs = [];
  await main(["hand", "44", "increment_one", "--keep-open", "--session", SESSION], { ...b.options, dir: b.dir, out: (line) => outs.push(line),
    pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => 1 });
  const record = await saved(b, 44);
  assert.equal(record.keepOpen, true); assert.equal(record.session, SESSION);
  assert.match(outs[0], /stays open/);
});

test("4.11 · a pull request handed over again through the library to keep its increment open, after the watcher took it, lands without closing it", async (t) => {
  const b = await box(t);
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: "bbbb-session", startWatcher: async () => {} });
  b.looks[41] = red;
  await watchOnce(b.options);
  const written = [];
  const library = async (args) => { written.push(args); return ""; };
  const lines = await handThroughLibrary({ pr: 41, increment: "increment_one", session: SESSION, branch: "claude/pr-41", keepOpen: true, storytree: library, now: () => at });
  assert.match(lines[0], /stays open for its next pull request/);
  b.options.storytree = async (args) => { b.calls.push(args); return args[1] === "waits" ? `  - event  ${written[0][7]} — increment_one  The one, on arc_a  An arc; check back 2026-10-13\n` : ""; };
  await adoptRequests(b.options);
  const record = await saved(b);
  assert.equal(record.keepOpen, true, "the record holds what the reply said");
  assert.equal(record.session, SESSION, "the claims released on merge are the latest handing session's");
  assert.equal(record.fixes.length, 1, "its fix sessions are kept");

  b.live.clear();
  b.calls.length = 0;
  b.looks[41] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, , verb]) => verb === "close"), "kept open, as the repeated hand-over asked");
  assert.match(b.lines.at(-1), /PR #41 merged: increment_one stays open/);
});

test("4.13 · a pull request handed over after its increment closed landed on an earlier one is watched, fixed and released, with no wait or close", async (t) => {
  const b = await box(t);
  b.options.disposition = async () => "landed";
  const storytree = b.options.storytree;
  b.options.storytree = async (args) => {
    if (args[2] === "wait" || args[2] === "unwait" || args[2] === "close") throw new Error(`increment "increment_one" is closed, and waits for nothing`);
    return storytree(args);
  };
  await hand({ ...b.options, pr: 42, increment: "increment_one", session: SESSION, startWatcher: async () => {} });
  assert.equal((await saved(b, 42)).closed, true, "the hand-off stands, marked as on a closed increment");
  b.looks[42] = { ...red, head: "h1" };
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 1, "its red gets a fix session");
  assert.match(b.fixes[0].brief, /already closed/, "told not to claim the closed increment");
  assert.match(b.fixes[0].brief, /watch\.mjs hand 42 increment_one/);
  b.live.clear();
  b.calls.length = 0;
  b.looks[42] = { state: "merged", head: "h2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls, [
    ["workspace", "let-go", "42", "--reason", "PR #42 merged; released by the watcher", "--merged"],
  ], "no wait cleared and no close tried");
  assert.match(b.lines.at(-1), /PR #42 merged: increment_one had already closed/);
  assert.ok(!b.lines.some((line) => line.includes("refused")), "nothing refused along the way");
  assert.deepEqual(await readdir(b.dir), []);

  await assert.rejects(hand({ ...b.options, storytree: async () => { throw new Error("increment_nope is not a live increment"); },
    pr: 43, increment: "increment_nope", session: SESSION, startWatcher: async () => {} }), /not a live increment/, "any other refusal still stops the hand-off");
});

const closedIncrement = (b) => {
  const storytree = b.options.storytree;
  b.options.storytree = async (args) => {
    if (args[2] === "wait" || args[2] === "unwait" || args[2] === "close") throw new Error(`increment "increment_one" is closed, and waits for nothing`);
    return storytree(args);
  };
};

test("4.68 · a hand-over whose increment closed withdrawn saves no record, holds the pull request off the merge queue, lets its claims go and starts no watcher", async (t) => {
  const b = await box(t);
  await handOff(b, 42);
  assert.equal((await saved(b, 42)).pr, 42, "an earlier hand-off of the pull request");
  closedIncrement(b);
  const asked = [], withheld = [];
  b.options.disposition = async (increment, project) => { asked.push([increment, project]); return "withdrawn"; };
  b.options.withhold = async (pr, repo) => { withheld.push([pr, repo]); };
  b.calls.length = 0;
  let started = 0;
  const result = await hand({ ...b.options, pr: 42, increment: "increment_one", session: SESSION, branch: "claude/pr-42", refused: true, startWatcher: async () => { started++; } });
  assert.deepEqual(asked, [["increment_one", undefined]], "the closed increment's outcome is read once");
  assert.deepEqual(withheld, [[42, "storytree-ai/storytree"]], "the pull request is held and dequeued");
  assert.equal(result.closed, true);
  assert.equal(result.withdrawn, true);
  assert.match(result.held, /owner/, "it says the pull request is left to the owner");
  assert.deepEqual(await readdir(b.dir), [], "no record, the earlier one gone");
  assert.equal(started, 0, "no watcher started for it");
  assert.equal(b.calls.filter((args) => args[0] === "workspace").length, 1, "one workspace call");
  assert.deepEqual(b.calls.find((args) => args[0] === "workspace").slice(0, 3), ["workspace", "let-go", "42"], "its claims let go, none held");
});

test("4.68 · a watched hand-off whose increment closes withdrawn is dropped at the next look, whatever its pull request reads, with no fix, review or enqueue", async (t) => {
  for (const look of [red, { state: "pending", head: "h1" }, { state: "pending", head: "h1", stranded: "PR_41" }]) {
    const b = await box(t);
    await handOff(b);
    const withheld = [], enqueued = [], asked = [];
    b.options.disposition = async (increment, project) => { asked.push([increment, project]); return "withdrawn"; };
    b.options.withhold = async (pr, repo) => { withheld.push([pr, repo]); };
    b.options.enqueue = async (id, head) => { enqueued.push([id, head]); };
    b.looks[41] = look;
    b.calls.length = 0;
    await watchOnce(b.options);
    assert.deepEqual(asked, [["increment_one", undefined]], `${look.state}: asked once`);
    assert.deepEqual(withheld, [[41, "storytree-ai/storytree"]], `${look.state}: held and dequeued`);
    assert.deepEqual(b.calls.map((args) => args.slice(0, 3)), [["workspace", "let-go", "41"]], `${look.state}: claims let go, nothing else`);
    assert.deepEqual([b.fixes.length, b.reviews.length, enqueued.length], [0, 0, 0], `${look.state}: no session, no enqueue`);
    assert.deepEqual(await readdir(b.dir), [], `${look.state}: forgotten`);
    assert.match(b.lines.at(-1), /PR #41.*increment_one.*withdrawn.*owner/, `${look.state}: said in the log`);
  }
});

test("4.68 · a watched hand-off whose increment is not withdrawn is watched as before, and a hold that failed keeps the record and starts nothing", async (t) => {
  const b = await box(t);
  await handOff(b);
  const asked = [], withheld = [];
  b.options.disposition = async (increment) => { asked.push(increment); return "landed"; };
  b.options.withhold = async (pr) => { withheld.push(pr); };
  b.looks[41] = red;
  await watchOnce(b.options);
  assert.deepEqual(asked, ["increment_one"]);
  assert.deepEqual(withheld, [], "a landed outcome is no withdrawal");
  assert.equal(b.fixes.length, 1, "its red gets a fix session");

  const w = await box(t);
  await handOff(w);
  w.options.disposition = async () => "withdrawn";
  w.options.withhold = async () => { throw new Error("gh: rate limited"); };
  w.options.enqueue = async () => { throw new Error("must not enqueue"); };
  w.looks[41] = red;
  w.calls.length = 0;
  await watchOnce(w.options);
  assert.equal((await saved(w)).pr, 41, "the record is kept for the next look");
  assert.equal(w.fixes.length, 0, "no fix session");
  assert.deepEqual(w.calls, [], "no claims let go while the pull request is not held");
  assert.ok(w.lines.some((line) => /PR #41/.test(line) && /rate limited/.test(line)), "said why");
});

test("4.68 · a hand-over of a withdrawn increment with no earlier record saves none and says the pull request is left to the owner", async (t) => {
  const b = await box(t);
  closedIncrement(b);
  b.options.disposition = async () => "withdrawn";
  b.options.withhold = async () => {};
  const result = await hand({ ...b.options, pr: 43, increment: "increment_one", session: SESSION, branch: "claude/pr-43", startWatcher: async () => {} });
  assert.equal(result.withdrawn, true);
  assert.deepEqual(await readdir(b.dir), []);
});

test("4.68 · the hand command for a withdrawn increment says its pull request is not watched, is held and is left to the owner, and never says it was handed to the watcher", async (t) => {
  const b = await box(t);
  closedIncrement(b);
  b.options.disposition = async () => "withdrawn";
  const withheld = [], lines = [];
  b.options.withhold = async (pr) => { withheld.push(pr); };
  let started = 0;
  const code = await main(["hand", "41", "increment_one", "--session", SESSION], { ...b.options, dir: b.dir, out: (line) => lines.push(line),
    pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => { started++; return 1; } });
  assert.equal(code, 0);
  assert.deepEqual(withheld, [41]);
  assert.equal(started, 0, "no watcher started");
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /^PR #41 is not watched: increment_one closed withdrawn.*hold label.*left to the owner/);
  assert.doesNotMatch(lines.join("\n"), /handed to the watcher/);
  assert.deepEqual(await readdir(b.dir), [], "no record");
});

test("4.68 · the box's disposition reads a closed increment's outcome from the library and says nothing when it cannot", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-disposition-"));
  t.after(() => removeTemp(dir));
  const asked = [];
  let answer = { stdout: JSON.stringify({ disposition: "withdrawn", pr: null }) };
  const box2 = boxDefaults({ home: dir, env: { LANES_DIR: dir }, exec: async (command, args) => {
    asked.push([command, ...args]);
    if (answer instanceof Error) throw answer;
    return answer;
  } });
  assert.equal(await box2.disposition("increment_one"), "withdrawn");
  assert.deepEqual(asked[0].slice(-5), ["library", "read", "increment_one", "--field", "outcome"]);
  answer = { stdout: JSON.stringify({ disposition: "landed", pr: 41 }) };
  assert.equal(await box2.disposition("increment_one"), "landed");
  for (const unread of [new Error("no such increment"), { stdout: "not json" }, { stdout: "{}" }]) {
    answer = unread;
    assert.equal(await box2.disposition("increment_one"), undefined);
  }
});

test("4.68 · the box's withhold puts the hold label on the pull request, takes it out of the merge queue, and is satisfied by one that was not queued", { skip: process.platform !== "linux" && "platform:linux: the fake gh is a bash script" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-withhold-"));
  t.after(() => removeTemp(dir));
  const bin = join(dir, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "gh"), `#!/usr/bin/env bash
echo "$*" >> "$(dirname "$0")/calls"
case "$1 $2" in
  "pr view") echo '{"id":"PR_node_7"}';;
  "api graphql")
    case "$(cat "$(dirname "$0")/mode")" in
      queued) echo '{}';;
      unqueued) echo "GraphQL: Pull request is not in the merge queue" >&2; exit 1;;
      *) echo "boom: rate limited" >&2; exit 1;;
    esac;;
esac
`);
  await chmod(join(bin, "gh"), 0o755);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = [bin, path].join(delimiter);
  const mode = (name) => writeFile(join(bin, "mode"), name);
  const calls = async () => (await readFile(join(bin, "calls"), "utf8")).trim().split("\n");
  const box2 = boxDefaults({ home: dir, env: { LANES_DIR: dir } });

  await mode("queued");
  await box2.withhold(7);
  assert.deepEqual(await calls(), [
    "pr edit 7 -R storytree-ai/storytree --add-label hold",
    "pr view 7 -R storytree-ai/storytree --json id",
    "api graphql -f id=PR_node_7 -f query=mutation($id: ID!) { dequeuePullRequest(input: {id: $id}) { mergeQueueEntry { position } } }",
  ]);
  await writeFile(join(bin, "calls"), "");
  await mode("unqueued");
  await box2.withhold(8, "acme/site");
  assert.deepEqual((await calls()).slice(0, 2), ["pr edit 8 -R acme/site --add-label hold", "pr view 8 -R acme/site --json id"]);
  await mode("broken");
  await assert.rejects(box2.withhold(9), /boom: rate limited/, "any other refusal of the dequeue is not swallowed");
});

test("4.22 · a hand-over holds the session's claims for its pull request on its branch, and those for its increment on none, until it merges or closes, says when it could not, and a pull request closed unmerged lets them go", async (t) => {
  const b = await box(t);
  const outs = [];
  await main(["hand", "41", "increment_one", "--session", SESSION], { ...b.options, dir: b.dir, out: (line) => outs.push(line),
    pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => 1 });
  assert.deepEqual(b.calls.at(-1), ["workspace", "hold", "41", "--holder", SESSION, "--branch", "claude/pr-41", "--increment", "increment_one"], "held on the pull request's own branch, with the claims taken on no branch for its increment");

  const said = await hand({ ...b.options, pr: 42, increment: "increment_two", session: "", branch: "claude/pr-42", startWatcher: async () => {} });
  assert.match(said.held, /no session id/);
  const unread = await hand({ ...b.options, pr: 43, increment: "increment_three", session: SESSION, branch: "", startWatcher: async () => {} });
  assert.match(unread.held, /branch could not be read/);
  assert.ok(!b.calls.some(([family, verb, pr]) => family === "workspace" && verb === "hold" && pr !== "41"), "nothing to hold them by, none held");
  const failing = { ...b.options, storytree: async (args) => { if (args[1] === "hold") throw new Error("the library is out of reach"); return ""; } };
  const refused = await hand({ ...failing, pr: 44, increment: "increment_four", session: SESSION, branch: "claude/pr-44", startWatcher: async () => {} });
  assert.match(refused.held, /could not be held \(the library is out of reach\)/);
  assert.equal((await saved(b, 44)).pr, 44, "the hand-off stands, and the close-out releases the claims as before");

  b.calls.length = 0;
  b.looks[41] = { state: "closed", head: "h1" };
  for (const pr of [42, 43, 44]) b.looks[pr] = { state: "pending", head: "h1" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.filter(([, verb]) => verb === "let-go"), [["workspace", "let-go", "41", "--reason", "PR #41 closed without merging; released by the watcher"]]);
});

test("4.23 · a pull request open past three days since it was handed over gives its claims up and goes back on its arc as ready work; a red at its session cap lets them go too", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = { state: "pending", head: "h1", branch: "claude/increment-one" };
  b.tick(3 * 86_400_000 - 60_000);
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, verb]) => verb === "let-go"), "within three days it holds them");
  b.tick(120_000);
  await watchOnce(b.options);
  assert.deepEqual(b.calls.slice(-3).map((call) => call.slice(0, 3)), [["arc", "increment", "edit"], ["arc", "increment", "unwait"], ["workspace", "let-go", "41"]]);
  assert.match(b.calls.at(-1)[4], /open for 3 days/);
  assert.deepEqual(b.calls.at(-2).slice(6), ["--reason", "PR #41 went back on its arc: it has been open for 3 days since it was handed over"], "its event wait's clear says why");
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
  assert.match(b.lines.at(-1), /PR #41 open past 3 days.*back on its arc/);

  const spent = await box(t);
  spent.options.cap = 3;
  await handOff(spent);
  spent.looks[41] = red;
  for (let round = 0; round < 4; round++) { await watchOnce(spent.options); spent.live.clear(); }
  assert.deepEqual(spent.calls.at(-3), ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 is still red after 3 sessions: it goes to the owner"], "its event wait's clear says why");
  assert.deepEqual(spent.calls.at(-2), ["workspace", "let-go", "41", "--reason", "PR #41 still red after 3 sessions; released by the watcher"], "released before its owner wait");
  assert.deepEqual(spent.calls.at(-1).slice(0, 6), ["arc", "increment", "wait", "increment_one", "--for", "owner"]);
});

test("4.23 · a red pull request open past three days since it was handed over starts no fix session: it goes back on its arc, once", async (t) => {
  const b = await box(t);
  await handOff(b);
  b.looks[41] = red;
  b.tick(3 * 86_400_000 + 60_000);
  await watchOnce(b.options);
  assert.equal(b.fixes.length, 0);
  assert.equal(b.reviews.length, 0);
  assert.equal(b.calls.filter(([, verb]) => verb === "let-go").length, 1);
  assert.deepEqual(await readdir(b.dir), [], "the hand-off is dropped");
});

test("4.24 · a hand-over from another machine runs on the configured machine, in its checkout as written there; with none configured its ssh is refused", async (t) => {
  assert.deepEqual(remoteCommand({ machine: "box", remoteCheckout: "~/src/shop" }, ["hand", "41", "increment_one", "--session", SESSION]),
    ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "box", `cd ~/src/shop && node packages/agent-pool/src/watch.mjs hand 41 increment_one --session ${SESSION}`]]);

  const home = await mkdtemp(join(tmpdir(), "lane-watch-nobox-"));
  t.after(() => removeTemp(home));
  await writeFile(join(home, "agent-pool.json"), JSON.stringify({ lanes: join(home, "lanes") }));
  const lines = [], written = [];
  assert.equal(await main(["handover", "41", "increment_one"], { home, env: { AGENT_POOL_CONFIG: join(home, "agent-pool.json") }, onBox: false, session: SESSION,
    out: (line) => lines.push(line), ownViewOf: async () => view(41), here: async (args) => { written.push(args); return ""; } }), 0);
  assert.match(lines.join("\n"), /names no machine to hand over to .*; handed over through the library instead/);
  assert.deepEqual(written.shift(), ["health", "contracts", "increment_one", "--commit", view(41).headRefOid], "the health preflight uses the pull request's head");
  assert.deepEqual(written.map((args) => args.slice(0, 4)), [["arc", "increment", "wait", "increment_one"], ["workspace", "hold", "41", "--holder"]]);
});

test("4.30 · a hand-over that finds no machine names the file to set it in; on Windows its library fallback starts storytree through node, not pnpm", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-watch-windows-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const lines = [], started = [];
  assert.equal(await main(["handover", "41", "increment_one"], { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, platform: "win32",
    exec: async (command, args) => { started.push([command, ...args]); return { stdout: "" }; },
    out: (line) => lines.push(line), ownViewOf: async () => view(41) }), 0);
  assert.ok(lines.join("\n").includes(`names no machine to hand over to (set "machine" and "machineCheckout" in ${file})`), lines.join("\n"));
  assert.deepEqual(started.shift(), [process.execPath, "--import", "tsx", "packages/cli/src/bins/storytree.ts", "health", "contracts", "increment_one", "--commit", view(41).headRefOid],
    "the health preflight also starts storytree through node");
  assert.deepEqual(started.map((command) => command.slice(0, 7)), [
    [process.execPath, "--import", "tsx", "packages/cli/src/bins/storytree.ts", "arc", "increment", "wait"],
    [process.execPath, "--import", "tsx", "packages/cli/src/bins/storytree.ts", "workspace", "hold", "41"]]);
});

test("4.67 · a hand-over off the box where GitHub's GraphQL is refused holds the session's claims on the pull request's own head branch, read through the REST API, never on the branch of the folder it runs from", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-watch-rest-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const pull = { number: 41, state: "open", head: { ref: "claude/pr-41", sha: "41".repeat(20), repo: { name: "storytree", full_name: "storytree-ai/storytree", owner: { login: "storytree-ai" } } },
    base: { repo: { full_name: "storytree-ai/storytree" } } };
  const lines = [], stories = [];
  const exec = async (command, args) => {
    const words = args.join(" ");
    if (command === "git") return { stdout: "claude/cloud-harness\n" };
    if (command === "gh" && /\bgraphql\b|\bpr view\b/.test(words)) throw Object.assign(new Error(`gh ${words}`), { stderr: "HTTP 403: GraphQL is not available" });
    if (command === "gh" && words.includes("repos/storytree-ai/storytree/pulls/41")) return { stdout: JSON.stringify(pull) };
    if (command === "gh") throw new Error(`unexpected gh ${words}`);
    stories.push(args.slice(2));
    return { stdout: "" };
  };
  assert.equal(await main(["handover", "41", "increment_one"], { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, platform: "linux", exec, out: (line) => lines.push(line) }), 0, lines.join("\n"));
  assert.deepEqual(stories[0], ["health", "contracts", "increment_one", "--commit", "41".repeat(20)], "the final health preflight reads the REST pull request's head");
  assert.deepEqual(stories.find((args) => args[0] === "workspace" && args[1] === "hold"),
    ["workspace", "hold", "41", "--holder", SESSION, "--branch", "claude/pr-41", "--increment", "increment_one"], lines.join("\n"));
});

test("4.32 · a hand-over read through the REST API refuses a pull request whose head is on a fork or that has merged, and holds nothing for it", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-watch-rest-refused-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const repo = (full) => ({ name: full.split("/")[1], full_name: full, owner: { login: full.split("/")[0] } });
  const refuse = async (pull) => {
    const lines = [], commands = [];
    const exec = async (command, args) => {
      if (command === "gh") return { stdout: JSON.stringify(pull) };
      if (command === "git") return { stdout: "claude/cloud-harness\n" };
      commands.push(args.slice(2));
      return { stdout: "" };
    };
    const code = await main(["handover", "41", "increment_one"], { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, platform: "linux", exec, out: (line) => lines.push(line) });
    return { code, text: lines.join("\n"), commands };
  };
  const base = { full_name: "storytree-ai/storytree" };

  const fork = await refuse({ state: "open", head: { ref: "claude/pr-41", repo: repo("mallory/storytree") }, base: { repo: base } });
  assert.equal(fork.code, 1, fork.text);
  assert.match(fork.text, /^not handed over: PR #41's head is not on storytree-ai\/storytree/, fork.text);
  assert.deepEqual(fork.commands, [], "no wait and no hold is written for a fork's pull request");

  const merged = await refuse({ state: "closed", merged_at: "2026-12-04T10:00:00Z", head: { ref: "claude/pr-41", repo: repo("storytree-ai/storytree") }, base: { repo: base } });
  assert.equal(merged.code, 1, merged.text);
  assert.match(merged.text, /^not handed over: PR #41 on storytree-ai\/storytree is merged, not open/, merged.text);
  assert.deepEqual(merged.commands, [], "no wait and no hold is written for a merged pull request");
});

test("4.44 · a hand-over GitHub cannot be asked about names why, a missing shared checkout or gh's own error, never a fork's refusal", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-"));
  t.after(() => removeTemp(dir));
  const file = join(dir, "agent-pool.json"), checkout = join(dir, "no-checkout");
  await writeFile(file, JSON.stringify({ checkout }));
  const lines = [];
  const quiet = { out: (line) => lines.push(line), env: { AGENT_POOL_CONFIG: file, LANES_DIR: join(dir, "lanes") } };
  assert.equal(await main(["hand", "93", "increment_one", "--session", SESSION], quiet), 1);
  assert.equal(await main(["hand", "93", "increment_one", "--session", SESSION], { ...quiet,
    viewOf: async () => { throw Object.assign(new Error("Command failed: gh pr view 93"), { stderr: "HTTP 502: Bad Gateway\n" }); } }), 1);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^not handed over: GitHub could not be asked about PR #93: the shared checkout .*no-checkout is not on this machine/);
  assert.match(lines[1], /^not handed over: GitHub could not be asked about PR #93: HTTP 502: Bad Gateway/);
  assert.ok(lines.every((line) => !/is not on storytree-ai\/storytree/.test(line)), "neither reads as a fork's pull request");
  assert.deepEqual(await readdir(join(dir, "lanes", "watch")), [], "nothing is handed over");
  assert.equal((await handOver({ pr: 93, increment: "increment_one", session: SESSION, onBox: true, local: async () => 1 })).code, 1,
    "on the box, hand's refusal is the hand-over's");
});

const requested = async (b, { pr = 41, increment = "increment_one", session = SESSION, keepOpen = false } = {}) => {
  const written = [];
  await handThroughLibrary({ pr, increment, session, branch: `claude/pr-${pr}`, head: `head-${pr}`, keepOpen, storytree: async (args) => { written.push(args); return ""; }, now: () => at });
  const wait = written.find((args) => args[0] === "arc" && args[2] === "wait");
  b.options.storytree = async (args) => { b.calls.push(args); return args[1] === "waits" ? `  - event  ${wait[7]} — ${increment}  The one, on arc_a  An arc; check back 2026-10-13\n` : ""; };
};

test("4.5 · a pull request the watcher takes from the library's wait is said at the second, with no milliseconds, as handed over through the library and watched for its increment", async (t) => {
  const b = await box(t);
  await requested(b);
  await adoptRequests({ ...b.options, now: () => at + 789 });
  assert.deepEqual(b.lines, ["2026-10-10T12:00:00Z PR #41: handed over through the library by session aaaa-session; watching it for increment_one"]);
});

test("4.5 · a pull request handed over again through the library is said at the second, with no milliseconds, naming the session and, when kept open, its increment", async (t) => {
  const b = await box(t);
  await hand({ ...b.options, pr: 41, increment: "increment_one", session: "bbbb-session", startWatcher: async () => {} });
  await requested(b, { keepOpen: true });
  await adoptRequests({ ...b.options, now: () => at + 789 });
  assert.deepEqual(b.lines, ["2026-10-10T12:00:00Z PR #41: handed over again through the library by session aaaa-session, to keep increment_one open"]);
});

test("4.5 · a library request for a pull request that is not the project's own is said at the second, with no milliseconds, with why, and its increment no longer waits on it", async (t) => {
  const b = await box(t);
  await requested(b, { pr: 43 });
  b.options.viewOf = async (pr) => view(pr, { cross: true });
  await adoptRequests({ ...b.options, now: () => at + 789 });
  assert.equal(b.lines.length, 1);
  assert.match(b.lines[0], /^2026-10-10T12:00:00Z PR #43: not handed over: PR #43's head is not on storytree-ai\/storytree.*; increment_one no longer waits on it$/);
});

test("4.81 · the base box's final hand command asks CI health at the pull request head, refuses the missing contract's full title before any wait, hold or record, accepts the same head once health passes, and defers only for keep-open", async (t) => {
  const b = await box(t);
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const health = ["health", "contracts", "increment_one", "--commit", "head-41"];
  let refused = true, started = 0;
  const lines = [];
  b.options.storytree = async (args) => {
    b.calls.push(args);
    if (args[0] === "health" && refused) throw new Error(missingTitle);
    return "";
  };
  const options = { ...b.options, out: (line) => lines.push(line), ownerOf: async () => undefined, project: async () => undefined,
    viewOf: async (pr) => ({ ...view(pr), headRefOid: `head-${pr}` }), pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => { started++; return 1; } };
  assert.equal(await main(["hand", "41", "increment_one", "--session", SESSION], options), 1);
  assert.deepEqual(lines, [`not handed over: ${missingTitle}`]);
  assert.deepEqual(b.calls, [health], "the health check is the only storytree call");
  assert.deepEqual(await readdir(b.dir), [], "no hand-off record was written");
  assert.equal(started, 0, "no watcher starts for a refused hand-over");

  refused = false;
  b.calls.length = 0;
  lines.length = 0;
  assert.equal(await main(["hand", "41", "increment_one", "--session", SESSION], options), 0, lines.join("\n"));
  assert.deepEqual(b.calls.map((args) => args.slice(0, 4)), [health.slice(0, 4), ["arc", "increment", "wait", "increment_one"], ["workspace", "hold", "41", "--holder"]]);
  assert.equal((await saved(b)).pr, 41);
  assert.equal(started, 1);

  refused = true;
  b.calls.length = 0;
  assert.equal(await main(["hand", "42", "increment_one", "--keep-open", "--session", SESSION], options), 0);
  assert.ok(!b.calls.some(([family]) => family === "health"), "keep-open writes its hand-off without the final health check");
  assert.ok(VIEW.some((field) => field.split(",").includes("headRefOid")), "the pull-request view asks GitHub for the head commit");
});

test("4.81 · the base direct library hand-over checks the head before its first write and keeps the full refusal through the ssh fallback, then accepts it; keep-open defers and a remote refusal returns unchanged", async (t) => {
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const directCalls = [];
  await assert.rejects(handThroughLibrary({ pr: 41, increment: "increment_one", session: SESSION, branch: "claude/pr-41", head: "head-library", now: () => at,
    storytree: async (args) => { directCalls.push(args); throw new Error(missingTitle); } }), (error) => {
    assert.equal(error.message, `not handed over: ${missingTitle}`);
    return true;
  });
  assert.deepEqual(directCalls, [["health", "contracts", "increment_one", "--commit", "head-library"]], "the refused direct route writes no wait or hold");

  const home = await mkdtemp(join(tmpdir(), "lane-watch-contracts-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const repo = { name: "storytree", full_name: "storytree-ai/storytree", owner: { login: "storytree-ai" } };
  const rest = await boxDefaults({ home, env: { AGENT_POOL_CONFIG: file }, exec: async () => ({ stdout: JSON.stringify({ state: "open", head: { ref: "claude/pr-41", sha: "head-41", repo }, base: { repo } }) }) }).ownViewOf(41);
  assert.equal(rest.headRefOid, "head-41", "the REST-shaped own view carries the head commit into the library route");
  const lines = [], written = [];
  let refused = true;
  const noSsh = async () => { throw new Error("spawn ssh ENOENT"); };
  const options = { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, out: (line) => lines.push(line), remote: noSsh,
    ownViewOf: async (pr) => ({ ...view(pr), headRefOid: `head-${pr}` }),
    here: async (args) => { written.push(args); if (args[0] === "health" && refused) throw new Error(missingTitle); return ""; } };
  assert.equal(await main(["handover", "41", "increment_one"], options), 1);
  assert.ok(lines.includes(`could not hand it over through the library either: not handed over: ${missingTitle}`), lines.join("\n"));
  assert.deepEqual(written, [["health", "contracts", "increment_one", "--commit", "head-41"]], "the fallback writes neither its event wait nor its claim hold");

  refused = false;
  written.length = 0;
  lines.length = 0;
  assert.equal(await main(["handover", "41", "increment_one"], options), 0, lines.join("\n"));
  assert.deepEqual(written.map((args) => args.slice(0, 4)), [
    ["health", "contracts", "increment_one", "--commit"], ["arc", "increment", "wait", "increment_one"], ["workspace", "hold", "41", "--holder"],
  ]);
  assert.deepEqual(written[0], ["health", "contracts", "increment_one", "--commit", "head-41"]);

  refused = true;
  written.length = 0;
  assert.equal(await main(["handover", "42", "increment_one", "--keep-open"], options), 0);
  assert.ok(!written.some(([family]) => family === "health"), "the library route defers its check for keep-open too");

  const remote = await handOver({ pr: 43, increment: "increment_one", session: SESSION, onBox: false, local: async () => {},
    remote: async () => { throw Object.assign(new Error("ssh returned the hand-over refusal"), { stdout: `not handed over: ${missingTitle}\n` }); } });
  assert.equal(remote.code, 1);
  assert.deepEqual(remote.lines, [`not handed over: ${missingTitle}`]);
});

test("4.81 · the base box refuses a final hand-over whose view has no headRefOid before any wait, hold or watcher record", async (t) => {
  const b = await box(t);
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const lines = [];
  let started = 0;
  b.options.storytree = async (args) => {
    b.calls.push(args);
    if (args[0] === "health") throw new Error(missingTitle);
    return "";
  };
  const options = { ...b.options, out: (line) => lines.push(line), ownerOf: async () => undefined, project: async () => undefined,
    viewOf: async (pr) => ({ ...view(pr), headRefOid: undefined }), pidFile: join(b.dir, "watch.pid"), argsOf: async () => "", startWatcher: async () => { started++; return 1; } };
  assert.equal(await main(["hand", "41", "increment_one", "--session", SESSION], options), 1, lines.join("\n"));
  assert.deepEqual(lines, [`not handed over: ${missingTitle}`]);
  assert.deepEqual(b.calls, [["health", "contracts", "increment_one", "--commit", undefined]], "the absent head cannot skip the health preflight");
  assert.deepEqual(await readdir(b.dir), [], "no hand-off record was written");
  assert.equal(started, 0, "no watcher starts for a refused hand-over");
});

test("4.81 · the base library fallback refuses a final hand-over with no head before its event wait or claim hold", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lane-watch-no-head-"));
  t.after(() => removeTemp(home));
  const file = join(home, "agent-pool.json");
  await writeFile(file, JSON.stringify({ lanes: join(home, "lanes") }));
  const missingTitle = "7.3 · The guarantee has its numbered test";
  const lines = [], written = [];
  const options = { home, env: { AGENT_POOL_CONFIG: file }, onBox: false, session: SESSION, out: (line) => lines.push(line),
    ownViewOf: async () => { throw new Error("GitHub is unavailable"); },
    ownBranchOf: async () => "claude/pr-41",
    remote: async () => { throw new Error("spawn ssh ENOENT"); },
    here: async (args) => { written.push(args); if (args[0] === "health") throw new Error(missingTitle); return ""; } };
  assert.equal(await main(["handover", "41", "increment_one"], options), 1, lines.join("\n"));
  assert.ok(lines.includes(`could not hand it over through the library either: not handed over: ${missingTitle}`), lines.join("\n"));
  assert.deepEqual(written, [["health", "contracts", "increment_one", "--commit", undefined]], "the fallback's absent head cannot skip the health preflight");
});
