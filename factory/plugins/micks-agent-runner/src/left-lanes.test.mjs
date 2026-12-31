import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { board, dispatching, engineArgs, leftRecord, poolWork, records, said, within } from "./fixtures/leaving-box.mjs";

const NOTHING = poolWork([]);

const claimsOf = (name) => [["increment", `increment_${name}`, `session-${name}`], ["capability", `capability_${name}`, `session-${name}`]];

const releasedOf = (name) => [`capability_${name} from session-${name}`, `increment_${name} from session-${name}`];

async function leftFolder(t, { claims, argsOf = async () => "", survey, ...extra }) {
  const events = [];
  const library = board(claims, events);
  let surveys = 0;
  const stand = await dispatching(t, {
    survey: async () => {
      events.push("survey");
      surveys += 1;
      return survey ? survey(surveys) : NOTHING;
    },
    argsOf, storytreeFor: library.storytreeFor, exited: library.exited, ...extra,
  });
  const surveyed = (count) => waitUntil(() => surveys >= count, 3_000, `${count} surveys`);
  const leave = (name, facts = {}) => leftRecord(stand.b.lanesDir, { increment: `increment_${name}`, project: "storytree", cwd: "/work/left",
    log: join(stand.b.lanesDir, `${name}.log`), session: `session-${name}`, ...facts });
  const gone = () => waitUntil(async () => (await records(stand.b.lanesDir)).length === 0, 3_000, "the left lane's record to be removed");
  return { ...stand, library, events, surveyed, surveys: () => surveys, leftLane: leave, gone };
}

test("3.71 · a left lane is left alone while its engine runs; once it is gone, and before the next survey, its session is recorded exited and its claims released, said in pool.status, and it is not ended again", async (t) => {
  let up = true, untouched;
  const stand = await leftFolder(t, {
    claims: claimsOf("left"),
    argsOf: async (pid) => (up && Number(pid) === 8181 ? engineArgs("increment_left") : ""),
    survey: (count) => {
      if (count === 3) {
        untouched = { released: stand.library.released(), exits: stand.library.exits.length };
        up = false;
        stand.events.push("engine gone");
      }
      return NOTHING;
    },
  });
  await stand.leftLane("left", { project: "other-project", pid: 8181 });
  stand.start();
  await stand.surveyed(3);
  assert.deepEqual(untouched, { released: [], exits: 0 });
  await stand.gone();
  await stand.surveyed(7);
  assert.deepEqual(stand.library.released(), releasedOf("left"));
  assert.equal(stand.library.exits.length, 1);
  const [{ session, kind, source, background, exits, project }] = stand.library.exits;
  assert.deepEqual({ session, kind, source, background, exits, project }, { session: "session-left", kind: "turn-ended", source: "tool", background: 0, exits: true, project: "other-project" });
  for (const call of stand.library.releases()) {
    assert.deepEqual([call.project, call.cwd, call.as, call.args[5]], ["other-project", "/work/left", "pool", "--reason"]);
  }
  const after = stand.events.slice(stand.events.indexOf("engine gone") + 1);
  assert.deepEqual(after.slice(0, 3).map((one) => one.split(" ")[0]), ["release", "release", "survey"], stand.events.join(", "));
  for (const name of ["session-left", "increment_left", "capability_left"]) assert.ok(stand.b.lines.some((line) => line.includes(name)), `${name}: ${stand.b.lines.join("\n")}`);
});

test("3.71 · a recorded pid that another program holds now counts as the engine gone, and so does a lane left with no engine and no log: each is ended before the first survey", async (t) => {
  const stand = await leftFolder(t, {
    claims: [...claimsOf("reused"), ...claimsOf("unstarted")],
    argsOf: async (pid) => (Number(pid) === 9191 ? "node /srv/web/server.js --port 80" : ""),
  });
  await stand.leftLane("reused", { pid: 9191 });
  await stand.leftLane("unstarted", { log: undefined });
  stand.start();
  await stand.surveyed(1);
  assert.deepEqual(stand.library.released(), [...releasedOf("reused"), ...releasedOf("unstarted")].sort());
  assert.equal(stand.events.indexOf("survey"), 4, stand.events.join(", "));
  await stand.gone();
});

test("3.71 · a session a left lane's record does not hold is read from the lane's log", async (t) => {
  const stand = await leftFolder(t, { claims: [...claimsOf("claude"), ...claimsOf("codex")] });
  await writeFile(join(stand.b.lanesDir, "claude.log"), said("session-claude"));
  await writeFile(join(stand.b.lanesDir, "codex.log"), `${JSON.stringify({ type: "thread.started", thread_id: "session-codex" })}\n`);
  await stand.leftLane("claude", { session: undefined });
  await stand.leftLane("codex", { session: undefined });
  stand.start();
  await stand.surveyed(1);
  assert.deepEqual(stand.library.released(), [...releasedOf("claude"), ...releasedOf("codex")].sort());
  assert.deepEqual(stand.library.exits.map((one) => one.session).sort(), ["session-claude", "session-codex"]);
  await stand.gone();
});

test("3.71 · while the noticeboard cannot be read a left lane's record is kept, and the lane is tried again before a later survey", async (t) => {
  const stand = await leftFolder(t, { claims: claimsOf("kept") });
  stand.library.state.unreadable = true;
  await stand.leftLane("kept");
  stand.start();
  await stand.surveyed(3);
  assert.deepEqual((await records(stand.b.lanesDir)).map((one) => one.increment), ["increment_kept"]);
  assert.ok(stand.library.calls.filter(({ args }) => args[0] === "noticeboard").length >= 2, "read again before each survey");
  assert.deepEqual(stand.library.released(), []);
  stand.library.state.unreadable = false;
  await stand.gone();
  assert.deepEqual(stand.library.released(), releasedOf("kept"));
});

test("3.71 · a refused release is said with the command's reason and stops nothing else", async (t) => {
  const stand = await leftFolder(t, { claims: [...claimsOf("first"), ...claimsOf("second")] });
  stand.library.refuse.set("increment_first", "increment_first is held by another session now");
  await stand.leftLane("first");
  await stand.leftLane("second");
  stand.start();
  await stand.surveyed(3);
  assert.deepEqual(stand.library.released().filter((one) => !one.startsWith("increment_first")), ["capability_first from session-first", ...releasedOf("second")]);
  assert.ok(stand.b.lines.some((line) => line.includes("increment_first") && line.includes("increment_first is held by another session now")), stand.b.lines.join("\n"));
});

test("3.71 · a dispatcher records each increment lane it runs and never ends its own, its engine gone or not; a planning lane has no record, and an ended lane's record is removed", async (t) => {
  const steps = {};
  const arcs = [{ id: "arc_plan", state: "active", title: "Plan me", created: "2026-10-01T00:00:00Z", openQuestions: 0 }];
  const stand = await leftFolder(t, {
    claims: [...claimsOf("own"), ...claimsOf("other")],
    survey: () => ({ ...poolWork(["increment_own"]), arcs }),
    maxLanes: async () => 3,
    runLane: async (options) => {
      if (!options.increment) { steps.planning = stand.hold(); return steps.planning.promise; }
      await writeFile(options.log, said("session-own"));
      steps.log = options.log;
      await options.track?.({ session: "session-own" });
      await options.track?.({ pid: 9090, log: options.log });
      steps.running = stand.hold();
      await steps.running.promise;
      await options.track?.({ pid: undefined });
      steps.ending = stand.hold();
      return steps.ending.promise;
    },
  });
  stand.start();
  await waitUntil(async () => (await records(stand.b.lanesDir))[0]?.pid === 9090, 3_000, "the running lane's record");
  const [record] = await records(stand.b.lanesDir);
  assert.deepEqual([record.increment, record.project, record.cwd, record.log, record.session], ["increment_own", "storytree", stand.b.repo, steps.log, "session-own"]);
  steps.running.release(0);
  await waitUntil(async () => steps.ending && steps.planning && (await records(stand.b.lanesDir))[0]?.pid === undefined, 3_000, "the engine to exit and the planning lane to start");
  await stand.leftLane("other");
  await waitUntil(async () => (await records(stand.b.lanesDir)).length === 1, 3_000, "the other lane to be ended");
  await stand.surveyed(stand.surveys() + 3);
  assert.deepEqual(stand.library.released(), releasedOf("other"));
  assert.deepEqual(stand.library.exits.map((one) => one.session), ["session-other"]);
  assert.deepEqual((await records(stand.b.lanesDir)).map((one) => one.increment), ["increment_own"]);
  steps.ending.release(0);
  await stand.gone();
});

test("3.71 · a lane left by a dispatcher told to leave is ended by the next one in the folder once its engine is gone", async (t) => {
  let up = false;
  const first = await dispatching(t, {
    survey: async () => poolWork(["increment_passed"]),
    argsOf: async (pid) => (Number(pid) === 7070 ? engineArgs("increment_passed") : ""),
    runLane: async (options) => {
      await writeFile(options.log, said("session-passed"));
      await options.track?.({ pid: 7070, log: options.log });
      up = true;
      return first.hold().promise;
    },
  });
  const run = first.start();
  await waitUntil(() => up, 3_000, "the first dispatcher's lane to start");
  first.leave();
  assert.equal(await within(run, 3_000, "the first dispatcher did not leave"), 0);
  const next = await leftFolder(t, { claims: claimsOf("passed"), lanesDir: first.b.lanesDir });
  next.start();
  await next.surveyed(1);
  assert.deepEqual(next.library.released(), releasedOf("passed"));
  await next.gone();
});
