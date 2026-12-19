import assert from "node:assert/strict";
import { test } from "node:test";

import { dropTestDatabases, testServerUrl, uniqueProjectName } from "@storytree/library/testing/pg";
import { openActivityLog } from "@storytree/session-management";

import * as cloud from "./cloud.mjs";
import { POOL_FAMILIES } from "./policy-verbs.mjs";

const INCREMENT = "increment_aaaaaaaaaaaa";
const OTHER = "increment_bbbbbbbbbbbb";
const words = { door: "command", say: (step) => step.command };
const pad = (n) => String(n).padStart(2, "0");

async function withLog(body) {
  const project = uniqueProjectName();
  const log = await openActivityLog(testServerUrl(), { machine: "cloud-log-test" });
  try {
    await body(log, project);
  } finally {
    await log.close();
    await dropTestDatabases([`storytree_${project}`]);
  }
}

async function ship(log, project, session, { count, version, branch, label }) {
  let start = 0;
  const records = [];
  for (let n = 0; n < count; n += 1) {
    const record = JSON.stringify(n === 0
      ? { type: "user", version, gitBranch: branch, marker: `${label}-line-${pad(n)}` }
      : { type: "assistant", marker: `${label}-line-${pad(n)}` });
    records.push({ part: "", start, finish: start + record.length + 1, record });
    start += record.length + 1;
  }
  await log.transcripts.store(project, session, records);
}

const lineWith = (text, needle) => text.split("\n").find((line) => line.includes(needle)) ?? "";

test("3.59 · pool cloud log shows a lane that never claimed, found by its beat's increment: its last beat time and not-ended state, its start facts from the first transcript record, and only the last 20 transcript lines by default or the last N given", async () => {
  await withLog(async (log, project) => {
    const lane = `${project}-lane`;
    await log.beats.beat(project, lane, { lane: true, increment: INCREMENT });
    await ship(log, project, lane, { count: 30, version: "2.1.77", branch: "claude/increment-aaaaaaaaaaaa-1a2b3c", label: "mine" });
    const stranger = `${project}-stranger`;
    await log.beats.beat(project, stranger, { lane: true, increment: OTHER });
    await ship(log, project, stranger, { count: 3, version: "6.6.6", branch: "claude/increment-bbbbbbbbbbbb-xyz", label: "stranger" });
    const beat = (await log.beats.of(project, [lane])).get(lane);

    const shown = await cloud.cloudLog(log, project, INCREMENT);
    assert.ok(shown.includes(lane), shown);
    assert.ok(shown.includes(beat.at), `the last beat's time ${beat.at} in:\n${shown}`);
    assert.match(lineWith(shown, beat.at), /not ended/i, shown);
    assert.ok(shown.includes("2.1.77"), `the Claude Code version from the first record, which is not among the last 20 lines:\n${shown}`);
    assert.ok(shown.includes("claude/increment-aaaaaaaaaaaa-1a2b3c"), shown);
    for (let n = 10; n < 30; n += 1) assert.ok(shown.includes(`mine-line-${pad(n)}`), `line ${n} is within the last 20:\n${shown}`);
    assert.ok(!shown.includes("mine-line-09"), "the 21st from the end is left out");
    assert.ok(!shown.includes("mine-line-00"), "the first record is read for facts, not printed as a tail line");
    assert.ok(shown.indexOf("mine-line-28") < shown.indexOf("mine-line-29"), "oldest first");
    assert.ok(!shown.includes(stranger) && !shown.includes("stranger-line") && !shown.includes("6.6.6"), "another increment's lane is not shown");

    const few = await cloud.cloudLog(log, project, INCREMENT, { lines: 3 });
    for (const n of [27, 28, 29]) assert.ok(few.includes(`mine-line-${pad(n)}`), few);
    assert.ok(!few.includes("mine-line-26") && !few.includes("mine-line-10"), few);
    assert.ok(few.includes("2.1.77") && few.includes("claude/increment-aaaaaaaaaaaa-1a2b3c"), "the start facts do not depend on N");
  });
});

test("3.59 · pool cloud log shows the sessions that claimed the increment even with no beat naming it, and its claim history, each claimed and released line with its session and time, oldest first, with an ended lane's end", async () => {
  await withLog(async (log, project) => {
    const first = `${project}-first`;
    const second = `${project}-second`;
    const claim = (session, kind, at) => log.append(project, { session, source: "tool", kind, increment: INCREMENT, reason: "cloud lane" }, { at });
    await claim(first, "claimed", "2026-12-01T10:00:00.000Z");
    await claim(first, "released", "2026-12-01T11:30:00.000Z");
    await claim(second, "claimed", "2026-12-02T09:15:00.000Z");
    await log.beats.beat(project, first, { lane: true, increment: INCREMENT });
    await log.beats.beat(project, first, { lane: true, increment: INCREMENT, ended: true });
    await log.beats.beat(project, second, { lane: true });
    await ship(log, project, second, { count: 2, version: "2.1.88", branch: "claude/increment-aaaaaaaaaaaa-second", label: "second" });
    const ended = (await log.beats.of(project, [first])).get(first);

    const shown = await cloud.cloudLog(log, project, INCREMENT);
    const at = ["2026-12-01T10:00:00.000Z", "2026-12-01T11:30:00.000Z", "2026-12-02T09:15:00.000Z"];
    assert.match(lineWith(shown, at[0]), new RegExp(`claimed.*${first}|${first}.*claimed`), shown);
    assert.match(lineWith(shown, at[1]), new RegExp(`released.*${first}|${first}.*released`), shown);
    assert.match(lineWith(shown, at[2]), new RegExp(`claimed.*${second}|${second}.*claimed`), shown);
    assert.ok(shown.indexOf(at[0]) < shown.indexOf(at[1]) && shown.indexOf(at[1]) < shown.indexOf(at[2]), `oldest first:\n${shown}`);
    assert.ok(shown.includes(ended.ended), `the ended lane's end ${ended.ended} in:\n${shown}`);
    assert.ok(shown.includes("2.1.88") && shown.includes("claude/increment-aaaaaaaaaaaa-second") && shown.includes("second-line-01"), `the claiming session's lane, found by its claim:\n${shown}`);
  });
});

test("3.59 · pool cloud log prints the claim history oldest first even when the claim lines were appended newest first", async () => {
  await withLog(async (log, project) => {
    const session = `${project}-lane`;
    const claim = (kind, at) => log.append(project, { session, source: "tool", kind, increment: INCREMENT, reason: "cloud lane" }, { at });
    await claim("released", "2026-12-03T08:00:00.000Z");
    await claim("claimed", "2026-12-01T10:00:00.000Z");
    await claim("claimed", "2026-12-02T09:15:00.000Z");

    const shown = await cloud.cloudLog(log, project, INCREMENT);
    const at = ["2026-12-01T10:00:00.000Z", "2026-12-02T09:15:00.000Z", "2026-12-03T08:00:00.000Z"];
    for (const stamp of at) assert.ok(shown.includes(stamp), `${stamp} in:\n${shown}`);
    assert.ok(shown.indexOf(at[0]) < shown.indexOf(at[1]) && shown.indexOf(at[1]) < shown.indexOf(at[2]), `oldest first:\n${shown}`);
  });
});

test("3.59 · pool cloud log for an increment no beat, transcript or claim names answers that nothing was found, and does not throw", async () => {
  await withLog(async (log, project) => {
    await log.beats.beat(project, `${project}-lane`, { lane: true, increment: OTHER });
    const shown = await cloud.cloudLog(log, project, INCREMENT);
    assert.match(shown, /nothing found/i, shown);
    assert.ok(shown.includes(INCREMENT), shown);
    assert.ok(!shown.includes(`${project}-lane`), "another increment's lane is not listed");
  });
});

test("3.59 · pool cloud log is a command-only verb in the pool family's inner family cloud, taking the increment as its first word and an optional lines count, and prints the lane's log from the context's log and project", async () => {
  await withLog(async (log, project) => {
    const pool = POOL_FAMILIES.find((one) => one.name === "pool");
    assert.ok(pool, `families: ${POOL_FAMILIES.map((one) => one.name)}`);
    const family = pool.families?.find((one) => one.name === "cloud");
    assert.ok(family, `inner families: ${pool.families?.map((one) => one.name)}`);
    const logVerb = family.verbs.find((one) => one.command.name === "log");
    assert.ok(logVerb, "the verb log");
    assert.equal(logVerb.command.family, "pool cloud");
    assert.equal(logVerb.tool?.name, undefined, "command only: no tool");
    assert.equal(logVerb.inputs.increment.word, 0);
    assert.equal(logVerb.inputs.lines?.optional, true, "lines is declared as an optional input");

    const lane = `${project}-lane`;
    await log.beats.beat(project, lane, { lane: true, increment: INCREMENT });
    await ship(log, project, lane, { count: 30, version: "2.1.77", branch: "claude/increment-aaaaaaaaaaaa-1a2b3c", label: "mine" });
    const context = { folder: "/work", project, session: "s1", log };

    const byDefault = await logVerb.act({ increment: INCREMENT }, context, words);
    assert.ok(byDefault.text.includes("mine-line-10") && !byDefault.text.includes("mine-line-09"), byDefault.text);
    for (const lines of [3, "3"]) {
      const few = await logVerb.act({ increment: INCREMENT, lines }, context, words);
      assert.ok(few.text.includes("mine-line-27") && few.text.includes("mine-line-29") && !few.text.includes("mine-line-26"), `lines ${typeof lines}: ${few.text}`);
    }
    const none = await logVerb.act({ increment: OTHER }, context, words);
    assert.match(none.text, /nothing found/i, none.text);
  });
});

test("3.60 · pool cloud log prints on a lane's text the head it started on, whether its SessionStart hook succeeded (with the error when it did not) and whether the library was reachable (with its error when not)", async () => {
  await withLog(async (log, project) => {
    const failed = `${project}-failed`;
    await log.beats.beat(project, failed, {
      lane: true,
      increment: INCREMENT,
      started: { head: "4f2a9c1d", hook: { ok: false, error: "pnpm install failed (exit 1)" }, library: { reachable: false, error: "storytree settings set library failed (exit 3)" } },
    });
    const shown = await cloud.cloudLog(log, project, INCREMENT);
    assert.match(shown, /started on 4f2a9c1d/, shown);
    assert.ok(shown.includes("SessionStart hook failed: pnpm install failed (exit 1)"), shown);
    assert.ok(shown.includes("library not reachable: storytree settings set library failed (exit 3)"), shown);
    assert.ok(!shown.includes("start facts not recorded") && !shown.includes("SessionStart hook ok") && !shown.includes("library reachable"), shown);
  });
  await withLog(async (log, project) => {
    await log.beats.beat(project, `${project}-ok`, { lane: true, increment: INCREMENT, started: { head: "abc1234", hook: { ok: true }, library: { reachable: true } } });
    const shown = await cloud.cloudLog(log, project, INCREMENT);
    assert.match(shown, /started on abc1234/, shown);
    assert.ok(shown.includes("SessionStart hook ok"), shown);
    assert.ok(shown.includes("library reachable") && !shown.includes("not reachable"), shown);
    assert.ok(!shown.includes("hook failed") && !shown.includes("no SessionStart hook outcome recorded") && !shown.includes("library not checked"), shown);
  });
  await withLog(async (log, project) => {
    await log.beats.beat(project, `${project}-bare`, { lane: true, increment: INCREMENT, started: { head: "def5678" } });
    const shown = await cloud.cloudLog(log, project, INCREMENT);
    assert.match(shown, /started on def5678/, shown);
    assert.ok(shown.includes("no SessionStart hook outcome recorded"), shown);
    assert.ok(shown.includes("library not checked"), shown);
    assert.ok(!shown.includes("SessionStart hook ok") && !shown.includes("hook failed") && !shown.includes("library reachable"), shown);
  });
});

test("3.60 · pool cloud log says start facts not recorded on a lane whose beats carry none, and says so once when another lane's beats carry them", async () => {
  await withLog(async (log, project) => {
    const old = `${project}-old`;
    await log.append(project, { session: old, source: "tool", kind: "claimed", increment: INCREMENT, reason: "cloud lane" }, { at: "2026-12-01T10:00:00.000Z" });
    await log.beats.beat(project, old, { lane: true, increment: INCREMENT });
    const shown = await cloud.cloudLog(log, project, INCREMENT);
    assert.ok(shown.includes(old), shown);
    assert.ok(shown.includes("start facts not recorded"), shown);
    assert.ok(!shown.includes("started on") && !shown.includes("SessionStart hook"), shown);

    const fresh = `${project}-fresh`;
    await log.beats.beat(project, fresh, { lane: true, increment: INCREMENT, started: { head: "abc1234", hook: { ok: true }, library: { reachable: true } } });
    const both = await cloud.cloudLog(log, project, INCREMENT);
    assert.equal(both.split("start facts not recorded").length - 1, 1, both);
    assert.ok(both.includes("SessionStart hook ok"), both);
  });
});
