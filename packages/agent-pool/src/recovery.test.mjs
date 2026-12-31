import assert from "node:assert/strict";
import { test } from "node:test";

import { laneFailed, leaveResidue } from "./recovery.mjs";

test("1.27 · a lane failed with no recovery (the out-of-memory path) is recorded, leaves no residue at its first failure and refused edits never throw, and at the third leaves the one no-more-offering residue naming each failure", async () => {
  const told = [];
  const said = [];
  let refuse = true;
  const storytree = async (args) => {
    told.push(args);
    if (args[0] === "library") return "The breakdown.";
    if (args[0] === "arc" && refuse) throw new Error("refused");
    return "";
  };
  const base = { increment: "increment_abc", project: "storytree", why: "killed out of memory (its scope's limit, 1 bytes)", logs: ["/lanes/three.log"], lane: undefined,
    started: "2026-10-06T00:00:00.000Z", storytree, day: "2026-10-06", dated: (line) => said.push(line), cwd: "/work", git: async () => "" };
  const failure = (n) => ({ at: `2026-10-0${n}T00:00:00.000Z`, why: `failure ${n}`, logs: [`/lanes/${n}.log`] });

  await laneFailed({ ...base, failed: async () => [failure(1)] });
  assert.deepEqual(told.filter((args) => args[0] === "arc"), []);
  assert.ok(said.some((line) => line.endsWith("failed (killed out of memory (its scope's limit, 1 bytes)): 1 of 3")));

  told.length = 0; refuse = false;
  await laneFailed({ ...base, failed: async () => [failure(1), failure(2), failure(3)] });
  const edits = told.filter((args) => args[0] === "arc");
  assert.equal(edits.length, 1);
  assert.match(edits[0][5], /^The breakdown\.\n\nResidue \(lane runner, 2026-10-06\): this increment's pool lanes failed 3 times, so the pool offers it no more/);
  assert.match(edits[0][5], /Each failure: 1\. 2026-10-01T00:00:00\.000Z: failure 1 \(\/lanes\/1\.log\); 2\. 2026-10-02T00:00:00\.000Z: failure 2 \(\/lanes\/2\.log\); 3\. 2026-10-03T00:00:00\.000Z: failure 3 \(\/lanes\/3\.log\)\. Read those logs and any worktree they left before starting again\.$/);
});

const holding = (session) => `3 claims now:\n  - increment increment_abc  Claude Code ${session} (ended), since 2026-10-06T00:00:00Z: build\n`
  + `  - capability capability_held  Claude Code ${session} (ended), since 2026-10-06T00:00:00Z: build\n`
  + `  - capability capability_free  Claude Code ${session} (ended), since 2026-10-06T00:00:00Z: build\n`;

const refusal = (args, said) => Object.assign(new Error(`Command failed: pnpm -s storytree ${args.join(" ")}\n${said}\n`), { code: 1, stdout: "", stderr: `${said}\nnothing was released by this call\n` });

const REASONS = {
  increment_abc: "A command of that session is still recorded as running.",
  capability_held: "That session still reads live: message it, and release only once it has stayed quiet.",
  capability_free: "The session log is locked by another release.",
};

function refusing({ session, refuses = () => false, unreadable = false, endsUnder = false, rereadFails = false }) {
  const edits = [], said = [], gone = new Set();
  const why = (id) => REASONS[id];
  let reads = 0;
  const storytree = async (args) => {
    if (args[0] === "noticeboard") {
      reads += 1;
      if (unreadable || (rereadFails && reads > 1)) throw refusal(args, "The library did not answer: connect ECONNREFUSED 127.0.0.1:5432.");
      return holding(session).split("\n").filter((line) => !gone.has(line.trim().split(/\s+/)[2])).join("\n");
    }
    if (args[0] === "workspace" && args[1] === "release") {
      if (endsUnder && gone.has(args[2])) throw refusal(args, `${session} doesn't hold ${args[2]}, and nobody else does.`);
      if (refuses(args[2])) throw refusal(args, why(args[2]));
      gone.add(args[2]);
      if (endsUnder && args[2] === "increment_abc") gone.add("capability_held").add("capability_free");
    }
    if (args[0] === "arc") edits.push(args[5]);
    return args[0] === "library" ? "The breakdown." : "";
  };
  return { storytree, edits, said, why, dated: (line) => said.push(line) };
}

const SESSION = "5e550000-0000-4000-8000-000000000139";
const residueOf = { increment: "increment_abc", session: SESSION, logs: ["/lanes/one.log", "/lanes/two.log"], day: "2026-10-06" };
const failedLane = { increment: "increment_abc", project: "storytree", why: "exit 3", logs: ["/lanes/one.log"], lane: SESSION,
  started: "2026-10-06T00:00:00.000Z", day: "2026-10-06", failed: async () => [{ at: "2026-10-06T00:00:00.000Z" }] };

const ids = (listed = "") => listed.split(", ").sort();

const logged = (said, id, why) => assert.ok(said.some((line) => line.includes(id) && line.includes(why)), `no line gives ${id} with the command's words:\n${said.join("\n")}`);

const beside = (text, id, why) => {
  const at = text.indexOf(why);
  assert.ok(at > 0 && new RegExp(`\\b${id}\\W{1,4}$`).test(text.slice(0, at)), `${id} is not beside its reason: ${text}`);
};

test("1.39 · The lane runner names as released only the claims the command released, and says each refused one with the command's reason", async () => {
  const run = refusing({ session: SESSION, refuses: (id) => id === "capability_held" });

  await laneFailed({ ...failedLane, storytree: run.storytree, dated: run.dated });

  const summaries = run.said.filter((line) => line.startsWith(`released ${SESSION}'s claims: `));
  assert.equal(summaries.length, 1, run.said.join("\n"));
  assert.deepEqual(ids(summaries[0].split(": ")[1]), ["capability_free", "increment_abc"]);
  logged(run.said, "capability_held", run.why("capability_held"));
  assert.doesNotMatch(run.said.join("\n"), /Command failed|nothing was released by this call/);
});

test("1.39 · the residue names as released only the claims the command released, and a refused one as still held with the command's reason", async () => {
  const run = refusing({ session: SESSION, refuses: (id) => id === "capability_held" });

  await leaveResidue({ ...residueOf, storytree: run.storytree, dated: run.dated });

  assert.equal(run.edits.length, 1);
  assert.deepEqual(ids(new RegExp(`Released its session ${SESSION}'s claims \\(([^)]*)\\)`).exec(run.edits[0])?.[1]), ["capability_free", "increment_abc"], run.edits[0]);
  assert.match(run.edits[0], /still held/i);
  beside(run.edits[0], "capability_held", run.why("capability_held"));
  assert.doesNotMatch(run.edits[0], /Command failed|nothing was released by this call|none held/);
  assert.deepEqual(ids(run.said.map((line) => /^residue written on increment_abc; released (.*)$/.exec(line)?.[1]).find(Boolean)), ["capability_free", "increment_abc"], run.said.join("\n"));
  logged(run.said, "capability_held", run.why("capability_held"));
});

test("1.39 · when the command refuses every release, nothing is named as released and the residue names each claim as still held, never that none was held", async () => {
  const run = refusing({ session: SESSION, refuses: () => true });
  const claimed = ["increment_abc", "capability_held", "capability_free"];

  await leaveResidue({ ...residueOf, storytree: run.storytree, dated: run.dated });
  await laneFailed({ ...failedLane, storytree: run.storytree, dated: run.dated });

  assert.deepEqual(run.said.filter((line) => line.startsWith(`released ${SESSION}'s claims`) || /; released /.test(line)), []);
  assert.doesNotMatch(run.edits[0], /none held/);
  assert.match(run.edits[0], /still held/i);
  for (const id of claimed) {
    beside(run.edits[0], id, run.why(id));
    logged(run.said, id, run.why(id));
  }
});

test("1.39 · when the noticeboard cannot be read, the residue says the claims could not be read, never that none was held, and nothing is thrown", async () => {
  const run = refusing({ session: SESSION, unreadable: true });

  await leaveResidue({ ...residueOf, storytree: run.storytree, dated: run.dated });

  assert.equal(run.edits.length, 1);
  assert.doesNotMatch(run.edits[0], /none held/);
  assert.match(run.edits[0], /claims could not be read/i);
});

test("1.39 · a claim the increment's release has already ended is named as released, though the command then refuses to release it again", async () => {
  const run = refusing({ session: SESSION, endsUnder: true });

  await leaveResidue({ ...residueOf, storytree: run.storytree, dated: run.dated });

  assert.deepEqual(ids(new RegExp(`Released its session ${SESSION}'s claims \\(([^)]*)\\)`).exec(run.edits[0])?.[1]), ["capability_free", "capability_held", "increment_abc"], run.edits[0]);
  assert.doesNotMatch(run.edits[0], /still held|doesn't hold/i);
  assert.deepEqual(ids(run.said.map((line) => /^residue written on increment_abc; released (.*)$/.exec(line)?.[1]).find(Boolean)), ["capability_free", "capability_held", "increment_abc"], run.said.join("\n"));
  assert.deepEqual(run.said.filter((line) => /refused|doesn't hold/i.test(line)), []);
});

test("1.39 · when the noticeboard cannot be read again after a refusal, the refused claim stays named as still held with the command's reason", async () => {
  const run = refusing({ session: SESSION, refuses: (id) => id === "capability_held", rereadFails: true });

  await leaveResidue({ ...residueOf, storytree: run.storytree, dated: run.dated });

  assert.deepEqual(ids(new RegExp(`Released its session ${SESSION}'s claims \\(([^)]*)\\)`).exec(run.edits[0])?.[1]), ["capability_free", "increment_abc"], run.edits[0]);
  assert.match(run.edits[0], /still held/i);
  beside(run.edits[0], "capability_held", run.why("capability_held"));
  logged(run.said, "capability_held", run.why("capability_held"));
});
