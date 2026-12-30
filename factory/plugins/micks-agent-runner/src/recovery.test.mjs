import assert from "node:assert/strict";
import { test } from "node:test";

import { laneFailed, leaveResidue } from "./recovery.mjs";

const holding = (session) => `3 claims now:\n  - increment increment_abc  Claude Code ${session} (ended), since 2026-10-06T00:00:00Z: build\n`
  + `  - capability capability_held  Claude Code ${session} (ended), since 2026-10-06T00:00:00Z: build\n`
  + `  - capability capability_free  Claude Code ${session} (ended), since 2026-10-06T00:00:00Z: build\n`;

const refusal = (args, said) => Object.assign(new Error(`Command failed: pnpm -s storytree ${args.join(" ")}\n${said}\n`), { code: 1, stdout: "", stderr: `${said}\nnothing was released by this call\n` });

function refusing({ session, refuses = () => false, unreadable = false }) {
  const edits = [], said = [], gone = new Set();
  const why = (id) => `${session} still reads live on ${id}: message it, and release only once it has stayed quiet.`;
  const storytree = async (args) => {
    if (args[0] === "noticeboard") {
      if (unreadable) throw refusal(args, "The library did not answer: connect ECONNREFUSED 127.0.0.1:5432.");
      return holding(session).split("\n").filter((line) => !gone.has(line.trim().split(/\s+/)[2])).join("\n");
    }
    if (args[0] === "workspace" && args[1] === "release") {
      if (refuses(args[2])) throw refusal(args, why(args[2]));
      gone.add(args[2]);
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
  assert.ok(run.edits[0].includes("capability_held") && run.edits[0].includes(run.why("capability_held")), run.edits[0]);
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
    assert.ok(run.edits[0].includes(run.why(id)), `${id}: ${run.edits[0]}`);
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
