import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock, test } from "node:test";

import { connect, type Library, type NewLine } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import { openActivityLog, type ActivityLog } from "../../activity/index.js";
import type { PlacedFile } from "../../claims/file-owners.js";
import { laneRows, type LaneRow, type Prediction } from "./lanes.js";
import * as summary from "./summary.js";
import { MEASURES_FAMILIES } from "./verbs.js";

function claudeLine(requestId: string, model: string, usage: { input: number; read?: number; created?: number; hour?: number; output: number }, sidechain = false, timestamp?: string): string {
  return JSON.stringify({
    type: "assistant", requestId, isSidechain: sidechain, ...(timestamp === undefined ? {} : { timestamp }),
    message: {
      model, role: "assistant",
      usage: {
        input_tokens: usage.input, cache_read_input_tokens: usage.read ?? 0, cache_creation_input_tokens: usage.created ?? 0, output_tokens: usage.output,
        ...(usage.hour === undefined ? {} : { cache_creation: { ephemeral_5m_input_tokens: (usage.created ?? 0) - usage.hour, ephemeral_1h_input_tokens: usage.hour } }),
      },
    },
  });
}

const { groupMeasures, measuresText, spreadOf } = summary;

const records = (lines: string[], part = "") => lines.map((record, index) => ({ part, start: index * 1_000, finish: index * 1_000 + 999, record }));

interface World {
  log: ActivityLog;
  library: Library;
  project: string;
  signUp: string;
  mail: string;
  emailForm: string;
  sender: string;
  inc: Record<"built" | "abandoned" | "old" | "sharedA" | "sharedB" | "unpriced", string>;
}

interface BackOff {
  readonly yieldingSession: string;
  readonly yieldingIncrement: string;
  readonly contested: { readonly kind: "capability" | "increment"; readonly id: string; readonly title: string };
  readonly holder: string;
  readonly tokens?: number;
  readonly dollars?: number;
  readonly unattributed: { readonly tokens?: string; readonly dollars?: string };
}

interface BackOffGroup {
  readonly contested: BackOff["contested"];
  readonly count: number;
  readonly holders: readonly string[];
  readonly yieldingIncrements: readonly string[];
  readonly yieldingSessions: readonly string[];
  readonly backOffs: readonly BackOff[];
}

type MeasuredLaneRow = LaneRow & { readonly backOffs: readonly BackOff[] };

function backOffsOf(row: LaneRow): readonly BackOff[] {
  return (row as MeasuredLaneRow).backOffs;
}

async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const signUp = (await library.addStory({ title: "Sign up" })).id;
    const mail = (await library.addStory({ title: "Mail" })).id;
    const emailForm = (await library.addCapability({ title: "Email form", story: signUp })).id;
    const sender = (await library.addCapability({ title: "Sender", story: mail })).id;
    const arc = await workRecords(library).createArc({ title: "Sign-up", intent: "Ship sign-up", endState: "Visitors sign up" });
    const add = async (title: string, capabilities: string[] = []) => (await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities })).id;
    const inc = {
      built: await add("Built", [emailForm]), abandoned: await add("Abandoned"), old: await add("Old"),
      sharedA: await add("Shared A"), sharedB: await add("Shared B"), unpriced: await add("Unpriced"),
    };
    await workRecords(library).closeIncrement(inc.built, { pr: "#5", disposition: "landed", date: "2026-11-10" });
    await workRecords(library).closeIncrement(inc.abandoned, { disposition: "withdrawn", note: "overtaken", date: "2026-11-11" });
    await workRecords(library).closeIncrement(inc.old, { pr: "#2", disposition: "landed", date: "2026-10-01" });
    await workRecords(library).closeIncrement(inc.sharedA, { disposition: "failed", note: "no", date: "2026-11-12" });
    await workRecords(library).closeIncrement(inc.sharedB, { disposition: "landed", pr: "#9", date: "2026-11-30" });
    await workRecords(library).closeIncrement(inc.unpriced, { disposition: "landed", pr: "#6", date: "2026-11-12" });
    await body({ log, library, project, signUp, mail, emailForm, sender, inc });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
}

test("20.1 a closed increment's lane is joined to its sessions' spend and list-price dollars, review rounds, pass measures and the stories it touched; what is not found is unattributed, never zero", async () => {
  await withWorld(async ({ log, library, project, signUp, mail, emailForm, sender, inc }) => {
    const hook = { source: "hook", folder: "/work", harness: "claude-code" } as const;
    await log.append(project, { ...hook, session: "L", kind: "claimed", increment: inc.built, reason: "build it" });
    await log.append(project, { ...hook, session: "F", kind: "claimed", capability: emailForm, under: inc.built, reason: "fix the red" });
    await log.append(project, { session: "pull-request-5", harness: "watcher", source: "tool", kind: "claimed", increment: inc.built, reason: "held for PR #5" });
    await log.append(project, { session: "pull-request-5", harness: "watcher", source: "tool", kind: "pr-red", pr: 5, increment: inc.built, conflict: false, checks: ["test"] });
    await log.append(project, { session: "watcher", harness: "watcher", source: "tool", kind: "queue-red", pr: 5, increment: inc.built, removedAt: "2026-11-10T01:00:00Z", commit: "abc", checks: ["test"], tests: [], outcome: "flake" });
    await log.append(project, { ...hook, session: "Y", kind: "claimed", increment: inc.abandoned, reason: "try it" });
    await log.append(project, { ...hook, session: "Z", kind: "claimed", increment: inc.sharedA, reason: "both" }, { at: "2026-11-05T10:00:00.000Z" });
    await log.append(project, { ...hook, session: "Z", kind: "claimed", increment: inc.sharedB, reason: "both" }, { at: "2026-11-05T11:00:00.000Z" });
    await log.append(project, { ...hook, session: "M", kind: "claimed", increment: inc.unpriced, reason: "a new model" });

    await log.transcripts.store(project, "L", records([
      claudeLine("req_1", "claude-opus-5-5", { input: 100, read: 1_000, output: 40 }),
      claudeLine("req_1", "claude-opus-5-5", { input: 100, read: 1_000, output: 40 }),
      claudeLine("req_2", "claude-opus-5-5", { input: 10, read: 2_000, created: 500, hour: 500, output: 60 }),
    ]));
    await log.transcripts.store(project, "L", records([claudeLine("req_a", "claude-haiku-4-5", { input: 2, read: 3_000, output: 8 }, true)], "a1"));
    await log.transcripts.store(project, "F", records([claudeLine("req_f", "claude-opus-5-5", { input: 1_000, output: 100 })]));
    await log.transcripts.store(project, "Z", records([claudeLine("req_z", "claude-opus-5-5", { input: 5, output: 5 }, false, "2026-11-05T10:30:00.000Z")]));
    await log.transcripts.store(project, "M", records([claudeLine("req_m", "claude-unreleased-9", { input: 7, output: 3 })]));

    const window = { from: "2026-11-01", to: "2026-11-15" };
    const rows = await laneRows({ log, library, project }, window, {
      prFiles: async (pr) => (pr === 5 ? ["packages/mail/src/send.ts"] : undefined),
      placeFiles: async (paths) => paths.map((file) => ({ file, path: file, story: { id: mail, title: "Mail" }, package: "packages/mail", capability: sender })),
      reviewRounds: async () => new Map([[inc.built, 2]]),
    });
    const by = new Map(rows.map((row) => [row.increment, row]));
    assert.deepEqual([...by.keys()].sort(), [inc.built, inc.abandoned, inc.sharedA, inc.unpriced].sort(), "only the increments closed in the window");

    const built = by.get(inc.built)!;
    assert.deepEqual(built.sessions, ["F", "L"], "the lane and its fix session; the watcher's hold is no agent's");
    assert.equal(built.tokens, 1_140 + 2_570 + 3_010 + 1_100, "each session's own requests once each, and its subagent's");
    assert.ok(Math.abs(built.dollars! - (13_040 + 342) / 1_000_000) < 1e-12, `list-price dollars, got ${built.dollars}`);
    assert.equal(built.rounds, 2);
    assert.equal(built.fixSessions, 1);
    assert.equal(built.queueReds, 1);
    assert.equal(built.disposition, "landed");
    assert.equal(built.pr, 5);
    assert.deepEqual(built.stories.map((one) => [one.id, one.by]).sort(), [[mail, "files"], [signUp, "list"]].sort());
    assert.deepEqual(built.capabilities.map((one) => [one.id, one.by]).sort(), [[emailForm, "list"], [sender, "files"]].sort());
    assert.deepEqual(built.unattributed, {});
    assert.deepEqual(built.caveats, {}, "every session read, each driving only this increment: no caveat");

    const abandoned = by.get(inc.abandoned)!;
    assert.equal(abandoned.tokens, undefined, "a session with no stored transcript leaves the spend unattributed, not zero");
    assert.match(abandoned.unattributed.tokens!, /Y has no transcript stored/);
    assert.equal(abandoned.rounds, 0, "the ledger holding no review for it is a real zero");
    assert.match(abandoned.unattributed.files!, /names no pull request/);

    const shared = by.get(inc.sharedA)!;
    assert.equal(shared.tokens, 10, "a session that drove two increments is split between them, not left unattributed");
    assert.equal(shared.unattributed.tokens, undefined);
    assert.match(shared.caveats.tokens!, /Z drove 2 increments/);

    const unpriced = by.get(inc.unpriced)!;
    assert.equal(unpriced.tokens, 10, "its tokens are found");
    assert.equal(unpriced.dollars, undefined, "but a model with no list price leaves its dollars unattributed");
    assert.match(unpriced.unattributed.dollars!, /claude-unreleased-9/);
    assert.match(unpriced.unattributed.files!, /#6's merge is not on the checkout's main line/);

    const bare = await laneRows({ log, library, project }, window);
    const plain = bare.find((row) => row.increment === inc.built)!;
    assert.equal(plain.rounds, undefined, "with no part keeping a QA ledger, review rounds are unattributed");
    assert.match(plain.unattributed.rounds!, /no part keeping a QA ledger/);
    assert.match(plain.unattributed.files!, /no git history or map placement/);
  });
});

function row(id: string, measures: Partial<LaneRow>): LaneRow {
  return {
    increment: id, title: id, closed: "2026-11-10", disposition: "landed", sessions: ["s"], fixSessions: 0, queueReds: 0,
    stories: [{ id: "story_s", title: "Sign up", by: "list" }], capabilities: [{ id: "capability_c", title: "Email form", by: "list" }], unattributed: {}, caveats: {}, ...measures,
  };
}

test("20.2 the measures print per story and per capability as median, middle half and range, with the lanes each was attributed for, and the command reads review rounds from the part keeping the ledger", async () => {
  assert.deepEqual(spreadOf([4, undefined, 1, 3, 2]), { lanes: 4, of: 5, median: 2.5, quartiles: [1.75, 3.25], range: [1, 4] });
  assert.deepEqual(spreadOf([undefined]), { lanes: 0, of: 1 });

  const rows = [
    row("increment_a", { tokens: 1_000, dollars: 1, rounds: 1 }),
    row("increment_b", { tokens: 3_000, dollars: 3, rounds: 3, fixSessions: 2, disposition: "failed" }),
    row("increment_c", { rounds: 2, unattributed: { tokens: "session X has no transcript stored in the log", dollars: "session X has no transcript stored in the log" } }),
  ];
  const [story] = groupMeasures(rows, (one) => one.stories);
  assert.equal(story!.lanes, 3);
  assert.equal(story!.landed, 2);
  assert.deepEqual(story!.tokens, { lanes: 2, of: 3, median: 2_000, quartiles: [1_500, 2_500], range: [1_000, 3_000] }, "a lane whose tokens are unattributed is left out, never a zero");

  const text = measuresText(rows, { from: "2026-11-04", to: "2026-11-10" });
  assert.match(text, /report only/);
  assert.match(text, /3 increments closed\. Attributed: tokens 2 of 3 \(67%\), dollars 2 of 3 \(67%\), review rounds 3 of 3 \(100%\)/);
  assert.match(text, /Per story[^]*Sign up \[story_s\]: 3 lanes, 2 landed \(67%\)\n {4}tokens: median 2,000, middle half 1,500–2,500, range 1,000–3,000 \(2 of 3 lanes\)\n {4}dollars: median \$2\.00/);
  assert.match(text, /Per capability[^]*Email form \[capability_c\]: 3 lanes/);
  assert.match(text, /fix sessions: fix sessions the watcher started/, "each measure is defined where it is printed");
  assert.match(text, /Not attributed:\n {2}increment_c \(increment_c\): tokens: session X has no transcript stored/);
  assert.match(measuresText([], { from: "2026-11-04", to: "2026-11-10" }), /No increment closed in that window/);

  const family = MEASURES_FAMILIES[0]!;
  await withWorld(async ({ log, library, project, inc }) => {
    const folder = mkdtempSync(path.join(tmpdir(), "measures-"));
    try {
      const context = {
        log, library, project, session: "me", folder, server: {} as never, placeFiles: async () => [],
        projectRecords: async () => [{ name: "Other" }, { name: "QA ledger", reviewRounds: async (_server: unknown, asked: string, increments: readonly string[]) => new Map(increments.map((id) => [id, asked === project ? 4 : 0])) }],
      };
      const answer = await family.bare!.act({ from: "2026-11-10", to: "2026-11-10", json: true }, context as never, {} as never);
      const report = JSON.parse(answer.text) as { rows: LaneRow[] };
      assert.deepEqual(report.rows.map((one) => [one.increment, one.rounds]), [[inc.built, 4]]);
      assert.match(report.rows[0]!.unattributed.files!, /#5's merge is not on the checkout's main line/, "a folder with no git history finds no pull request's merge");
      const today = new Date().toISOString().slice(0, 10);
      const week = JSON.parse((await family.bare!.act({ json: true }, context as never, {} as never)).text) as { window: { from: string; to: string } };
      assert.deepEqual(week.window, { from: new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10), to: today });
      await assert.rejects(family.bare!.act({ from: "2026-11-31", json: false }, context as never, {} as never), /not a day/);
      await assert.rejects(family.bare!.act({ from: "2026-11-12", to: "2026-11-10", json: false }, context as never, {} as never), /after --to/);
    } finally {
      await removeTemp(folder);
    }
  });
});

test("20.7 a session that claimed several increments is split among them by the increment it claimed most recently at each request, and an increment with an unread session counts its readable ones as a lower bound naming it", async () => {
  await withWorld(async ({ log, library, project, emailForm, sender, inc }) => {
    const hook = { source: "hook", folder: "/work", harness: "claude-code" } as const;
    await log.append(project, { ...hook, session: "S", kind: "claimed", increment: inc.sharedA, reason: "first" }, { at: "2026-11-05T10:00:00.000Z" });
    await log.append(project, { ...hook, session: "S", kind: "claimed", capability: sender, under: inc.sharedB, reason: "then" }, { at: "2026-11-05T12:00:00.000Z" });
    await log.append(project, { ...hook, session: "S", kind: "claimed", increment: inc.sharedA, reason: "again" }, { at: "2026-11-05T14:00:00.000Z" });
    await log.transcripts.store(project, "S", records([
      claudeLine("req_s0", "claude-opus-5-5", { input: 1, output: 0 }, false, "2026-11-05T09:00:00.000Z"),
      claudeLine("req_s1", "claude-opus-5-5", { input: 10, output: 2 }, false, "2026-11-05T11:00:00.000Z"),
      claudeLine("req_s2", "claude-opus-5-5", { input: 100, output: 0 }, false, "2026-11-05T13:00:00.000Z"),
      claudeLine("req_s3", "claude-opus-5-5", { input: 1_000, output: 0 }),
      claudeLine("req_s4", "claude-opus-5-5", { input: 10_000, output: 0 }, false, "2026-11-05T15:00:00.000Z"),
    ]));
    await log.transcripts.store(project, "S", records([claudeLine("req_s5", "claude-opus-5-5", { input: 100_000, output: 0 }, true, "2026-11-05T13:30:00.000Z")], "a1"));

    await log.append(project, { ...hook, session: "R", kind: "claimed", increment: inc.built, reason: "build it" });
    await log.append(project, { ...hook, session: "U", kind: "claimed", capability: emailForm, under: inc.built, reason: "help" });
    await log.transcripts.store(project, "R", records([claudeLine("req_r", "claude-opus-5-5", { input: 7, output: 1 }, false, "2026-11-06T09:00:00.000Z")]));

    const window = { from: "2026-11-01", to: "2026-11-30" };
    const rows = await laneRows({ log, library, project }, window);
    const by = new Map(rows.map((one) => [one.increment, one]));

    const first = by.get(inc.sharedA)!;
    assert.equal(first.tokens, 1 + 12, "the request before every claim and the one after the first claim on Shared A");
    assert.ok(Math.abs(first.dollars! - (11 * 4 + 2 * 20) / 1_000_000) < 1e-12, `Shared A's own requests at list price, got ${first.dollars}`);
    assert.equal(first.unattributed.tokens, undefined);
    assert.equal(first.unattributed.dollars, undefined);
    assert.match(first.caveats.tokens!, /session S drove 2 increments/);
    assert.match(first.caveats.tokens!, /claimed most recently/);
    assert.match(first.caveats.dollars!, /session S drove 2 increments/);
    assert.match(first.caveats.dollars!, /claimed most recently/);

    const second = by.get(inc.sharedB)!;
    assert.equal(second.tokens, 100 + 1_000 + 10_000 + 100_000, "after the capability claimed under Shared B: a request with no time goes with the one before, a re-claim of Shared A moves nothing back, and the subagent's request is split too");
    assert.ok(Math.abs(second.dollars! - 111_100 * 4 / 1_000_000) < 1e-12, `Shared B's requests at list price, got ${second.dollars}`);
    assert.equal(second.unattributed.tokens, undefined);
    assert.equal(second.unattributed.dollars, undefined);
    assert.match(second.caveats.tokens!, /session S drove 2 increments/);
    assert.match(second.caveats.dollars!, /claimed most recently/);

    const built = by.get(inc.built)!;
    assert.deepEqual(built.sessions, ["R", "U"]);
    assert.equal(built.tokens, 8, "the readable session's tokens, the unread one's left out");
    assert.ok(Math.abs(built.dollars! - (7 * 4 + 1 * 20) / 1_000_000) < 1e-12, `the readable session's dollars, got ${built.dollars}`);
    assert.equal(built.unattributed.tokens, undefined);
    assert.equal(built.unattributed.dollars, undefined);
    assert.match(built.caveats.tokens!, /a lower bound/);
    assert.match(built.caveats.tokens!, /U has no transcript stored/);
    assert.match(built.caveats.dollars!, /a lower bound/);
    assert.match(built.caveats.dollars!, /U has no transcript stored/);
  });

  const text = measuresText([
    row("increment_d", { title: "Driven", tokens: 8, dollars: 1, rounds: 1, caveats: { tokens: "a lower bound: session U has no transcript stored", dollars: "a lower bound: session U has no transcript stored" } }),
  ], { from: "2026-11-04", to: "2026-11-10" });
  assert.match(text, /Attributed: tokens 1 of 1 \(100%\), dollars 1 of 1 \(100%\)/, "a caveated measure is counted");
  assert.match(text, /\nCounted with a caveat:\n {2}increment_d \(Driven\): tokens: a lower bound: session U has no transcript stored; dollars: a lower bound: session U has no transcript stored(\n|$)/);
  assert.doesNotMatch(text, /Not attributed:/);
});

test("20.8 · a refused session, including one refused at its first claim with nothing to release, that ends without landing or hand-over is excluded from sessions, spend and fixes but listed with its own spend; landed, handed-over and ordinary-lane cases stay distinct", async () => {
  await withWorld(async ({ log, library, project, emailForm, sender, inc }) => {
    const hook = { source: "hook", folder: "/work", harness: "claude-code" } as const;
    const append = (session: string, line: Record<string, unknown>, at: string) => log.append(project, { ...hook, session, ...line } as NewLine, { at });

    await append("L", { kind: "claimed", increment: inc.built, reason: "build" }, "2026-11-10T00:00:00.000Z");
    await append("B", { kind: "claimed", increment: inc.built, reason: "try" }, "2026-11-10T00:30:00.000Z");
    await append("B", { kind: "claim-refused", capability: emailForm, under: inc.built, holder: "holder-lane", reason: "yield" }, "2026-11-10T00:45:00.000Z");
    await append("B", { kind: "claim-refused", capability: sender, under: inc.built, holder: "holder-second-part", reason: "yield again" }, "2026-11-10T00:45:30.000Z");
    await append("B", { kind: "session-ended", reason: "backed off" }, "2026-11-10T00:46:00.000Z");

    await append("pull-request-5", { kind: "pr-red", pr: 5, increment: inc.built, conflict: false, checks: ["test"] }, "2026-11-10T01:00:00.000Z");
    await append("F", { kind: "session-named", title: "Fix PR #5, session 1" }, "2026-11-10T01:00:30.000Z");
    await append("F", { kind: "claimed", capability: emailForm, under: inc.built, reason: "fix the first red" }, "2026-11-10T01:01:00.000Z");
    await append("F", { kind: "claim-refused", capability: emailForm, under: inc.built, holder: "holder-fix", reason: "yield" }, "2026-11-10T01:02:00.000Z");
    await append("F", { kind: "turn-ended", exits: true, background: 0 }, "2026-11-10T01:03:00.000Z");
    await append("pull-request-5", { kind: "pr-red", pr: 5, increment: inc.built, conflict: false, checks: ["test"] }, "2026-11-10T02:00:00.000Z");
    await append("O", { kind: "session-started", how: "startup" }, "2026-11-10T02:00:05.000Z");
    await append("O", { kind: "claimed", capability: emailForm, under: inc.built, reason: "ordinary work" }, "2026-11-10T02:00:10.000Z");
    await append("O", { kind: "claim-refused", capability: emailForm, under: inc.built, holder: "holder-ordinary-second-red", reason: "yield" }, "2026-11-10T02:00:15.000Z");
    await append("O", { kind: "session-ended", reason: "backed off" }, "2026-11-10T02:00:20.000Z");
    await append("G", { kind: "session-named", title: "Fix PR #5, session 2" }, "2026-11-10T02:00:30.000Z");
    await append("G", { kind: "claimed", capability: emailForm, under: inc.built, reason: "fix the second red" }, "2026-11-10T02:01:00.000Z");
    await append("G", { kind: "session-ended", reason: "fix tried" }, "2026-11-10T02:02:00.000Z");

    await append("S", { kind: "claimed", increment: inc.built, reason: "finish after a refusal" }, "2026-11-10T03:00:00.000Z");
    await append("S", { kind: "claim-refused", capability: emailForm, under: inc.built, holder: "holder-landing", reason: "yield" }, "2026-11-10T03:01:00.000Z");
    await append("S", { kind: "closed", increment: inc.built, disposition: "landed" }, "2026-11-10T03:02:00.000Z");
    await append("S", { kind: "session-ended", reason: "landed" }, "2026-11-10T03:03:00.000Z");

    await append("T", { kind: "claimed", increment: inc.sharedB, reason: "hand over after a refusal" }, "2026-11-11T10:00:00.000Z");
    await append("T", { kind: "claim-refused", increment: inc.sharedB, holder: "holder-before-handover", reason: "yield" }, "2026-11-11T10:01:00.000Z");
    await append("pull-request-9", { kind: "claimed", increment: inc.sharedB, reason: "held for PR #9", takenOverFrom: "T" }, "2026-11-11T10:02:00.000Z");
    await append("T", { kind: "session-ended", reason: "handed over" }, "2026-11-11T10:03:00.000Z");

    await append("C", { kind: "claimed", increment: inc.abandoned, reason: "ordinary lane" }, "2026-11-11T11:00:00.000Z");
    await append("C", { kind: "claim-refused", increment: inc.abandoned, holder: "holder-increment", reason: "yield" }, "2026-11-11T11:01:00.000Z");
    await append("C", { kind: "turn-ended", exits: true, background: 0 }, "2026-11-11T11:02:00.000Z");

    await append("pull-request-8", { kind: "pr-red", pr: 8, increment: inc.sharedA, conflict: false, checks: ["test"] }, "2026-11-12T04:00:00.000Z");
    await append("X", { kind: "session-named", title: "Fix PR #8, session 1" }, "2026-11-12T04:00:30.000Z");
    await append("X", { kind: "claim-refused", increment: inc.sharedA, holder: "holder-refusal-only-readable", reason: "first attempt refused" }, "2026-11-12T04:01:00.000Z");
    await append("X", { kind: "session-ended", reason: "backed off" }, "2026-11-12T04:02:00.000Z");
    await append("pull-request-8", { kind: "pr-red", pr: 8, increment: inc.sharedA, conflict: false, checks: ["test"] }, "2026-11-12T05:00:00.000Z");
    await append("W", { kind: "session-named", title: "Fix PR #8, session 2" }, "2026-11-12T05:00:30.000Z");
    await append("W", { kind: "claim-refused", increment: inc.sharedA, holder: "holder-refusal-only-unread", reason: "first attempt refused" }, "2026-11-12T05:01:00.000Z");
    await append("W", { kind: "turn-ended", exits: true, background: 0 }, "2026-11-12T05:02:00.000Z");

    await append("U", { kind: "claimed", increment: inc.unpriced, reason: "ordinary lane" }, "2026-11-12T12:00:00.000Z");
    await append("U", { kind: "claim-refused", increment: inc.unpriced, holder: "holder-unpriced", reason: "yield" }, "2026-11-12T12:01:00.000Z");
    await append("U", { kind: "session-ended", reason: "backed off" }, "2026-11-12T12:02:00.000Z");

    await log.transcripts.store(project, "L", records([claudeLine("req_l", "claude-opus-5-5", { input: 7, output: 1 })]));
    await log.transcripts.store(project, "B", records([claudeLine("req_b", "claude-opus-5-5", { input: 100, output: 10 })]));
    await log.transcripts.store(project, "F", records([claudeLine("req_f", "claude-opus-5-5", { input: 200, output: 20 })]));
    await log.transcripts.store(project, "G", records([claudeLine("req_g", "claude-opus-5-5", { input: 10, output: 2 })]));
    await log.transcripts.store(project, "S", records([claudeLine("req_s", "claude-opus-5-5", { input: 5, output: 1 })]));
    await log.transcripts.store(project, "T", records([claudeLine("req_t", "claude-opus-5-5", { input: 6, output: 1 })]));
    await log.transcripts.store(project, "X", records([claudeLine("req_x", "claude-opus-5-5", { input: 20, output: 10 })]));
    await log.transcripts.store(project, "U", records([claudeLine("req_u", "claude-unreleased-9", { input: 7, output: 3 })]));

    const rows = await laneRows({ log, library, project }, { from: "2026-11-01", to: "2026-11-30" });
    const by = new Map(rows.map((one) => [one.increment, one]));
    const built = by.get(inc.built)!;
    assert.deepEqual(built.sessions, ["G", "L", "S"], "the ordinary and fix back-offs are gone; the same-session landing remains");
    assert.equal(built.tokens, 8 + 12 + 6, "only the counted sessions' spend");
    assert.equal(built.dollars, (48 + 80 + 40) / 1_000_000);
    assert.equal(built.fixSessions, 1, "the first red's named fix backed off; the second red's ordinary start is not a watcher fix and its named fix tried");
    assert.deepEqual(backOffsOf(built), [
      {
        yieldingSession: "B", yieldingIncrement: inc.built,
        contested: { kind: "capability", id: emailForm, title: "Email form" }, holder: "holder-lane",
        tokens: 110, dollars: 0.0006, unattributed: {},
      },
      {
        yieldingSession: "B", yieldingIncrement: inc.built,
        contested: { kind: "capability", id: sender, title: "Sender" }, holder: "holder-second-part",
        tokens: 110, dollars: 0.0006, unattributed: {},
      },
      {
        yieldingSession: "F", yieldingIncrement: inc.built,
        contested: { kind: "capability", id: emailForm, title: "Email form" }, holder: "holder-fix",
        tokens: 220, dollars: 0.0012, unattributed: {},
      },
      {
        yieldingSession: "O", yieldingIncrement: inc.built,
        contested: { kind: "capability", id: emailForm, title: "Email form" }, holder: "holder-ordinary-second-red",
        unattributed: {
          tokens: "session O has no transcript stored in the log",
          dollars: "session O has no transcript stored in the log",
        },
      },
    ]);

    const abandoned = by.get(inc.abandoned)!;
    assert.deepEqual(abandoned.sessions, []);
    assert.equal(abandoned.tokens, undefined);
    assert.equal(abandoned.dollars, undefined);
    assert.equal(abandoned.fixSessions, 0, "an ordinary lane back-off with no red never makes this negative");
    assert.deepEqual(backOffsOf(abandoned), [{
      yieldingSession: "C", yieldingIncrement: inc.abandoned,
      contested: { kind: "increment", id: inc.abandoned, title: "Abandoned" }, holder: "holder-increment",
      unattributed: {
        tokens: "session C has no transcript stored in the log",
        dollars: "session C has no transcript stored in the log",
      },
    }]);

    const refusalOnly = by.get(inc.sharedA)!;
    assert.equal(refusalOnly.fixSessions, 0, "both reds started a fix whose first attempt was refused, with no successful claim; the second red is excluded too");
    assert.deepEqual(refusalOnly.sessions, []);
    assert.deepEqual(backOffsOf(refusalOnly), [
      {
        yieldingSession: "X", yieldingIncrement: inc.sharedA,
        contested: { kind: "increment", id: inc.sharedA, title: "Shared A" }, holder: "holder-refusal-only-readable",
        tokens: 30, dollars: 0.00028, unattributed: {},
      },
      {
        yieldingSession: "W", yieldingIncrement: inc.sharedA,
        contested: { kind: "increment", id: inc.sharedA, title: "Shared A" }, holder: "holder-refusal-only-unread",
        unattributed: {
          tokens: "session W has no transcript stored in the log",
          dollars: "session W has no transcript stored in the log",
        },
      },
    ]);

    const unpriced = by.get(inc.unpriced)!;
    assert.deepEqual(unpriced.sessions, []);
    assert.deepEqual(backOffsOf(unpriced), [{
      yieldingSession: "U", yieldingIncrement: inc.unpriced,
      contested: { kind: "increment", id: inc.unpriced, title: "Unpriced" }, holder: "holder-unpriced",
      tokens: 10, unattributed: { dollars: "no list price for claude-unreleased-9" },
    }]);

    const handed = by.get(inc.sharedB)!;
    assert.deepEqual(handed.sessions, ["T"], "a refusal followed by watcher hand-over is not a back-off");
    assert.equal(handed.tokens, 7);
    assert.equal(handed.dollars, 44 / 1_000_000);
    assert.deepEqual(backOffsOf(handed), []);

    const arc = (await workRecords(library).listIncrements()).find((one) => one.id === inc.built)!.fields.arc as string;
    const addClosed = async (title: string) => {
      const id = (await workRecords(library).addIncrement({ arc, title, objective: title, body: title, capabilities: [] })).id;
      await workRecords(library).closeIncrement(id, { pr: "#7", disposition: "landed", date: "2026-11-13" });
      return id;
    };
    const cloudA = await addClosed("Cloud A");
    const cloudB = await addClosed("Cloud B");
    const cloudC = await addClosed("Cloud C");
    await append("R1", { kind: "claimed", increment: cloudA, reason: "cloud lane" }, "2026-11-13T00:00:00.000Z");
    await append("R1", { kind: "claim-refused", increment: cloudA, holder: "holder-cloud", reason: "yield" }, "2026-11-13T00:01:00.000Z");
    await append("R1", { kind: "released", increment: cloudA }, "2026-11-13T00:02:00.000Z");
    await append("R3", { kind: "claimed", increment: cloudA, reason: "cloud lane released first" }, "2026-11-13T01:00:00.000Z");
    await append("R3", { kind: "released", increment: cloudA }, "2026-11-13T01:01:00.000Z");
    await append("R3", { kind: "claim-refused", increment: cloudA, holder: "holder-cloud-late", reason: "yield" }, "2026-11-13T01:02:00.000Z");
    await append("R2", { kind: "claimed", increment: cloudB, reason: "cloud lane" }, "2026-11-13T02:00:00.000Z");
    await append("R2", { kind: "claim-refused", increment: cloudB, holder: "holder-cloud-other", reason: "yield" }, "2026-11-13T02:01:00.000Z");
    await append("R2", { kind: "released", increment: cloudA }, "2026-11-13T02:02:00.000Z");
    await append("R4", { kind: "claim-refused", capability: emailForm, under: cloudC, holder: "holder-cloud-first", reason: "cloud lane" }, "2026-11-13T03:00:00.000Z");
    await append("R5", { kind: "claim-refused", capability: emailForm, under: cloudC, holder: "holder-cloud-then-claims", reason: "cloud lane" }, "2026-11-13T03:10:00.000Z");
    await append("R5", { kind: "claimed", capability: emailForm, under: cloudC, reason: "claims after the refusal" }, "2026-11-13T03:11:00.000Z");

    const cloudRows = new Map((await laneRows({ log, library, project }, { from: "2026-11-13", to: "2026-11-13" })).map((one) => [one.increment, one]));
    const cloudBackedOff = cloudRows.get(cloudA)!;
    assert.deepEqual(cloudBackedOff.sessions, ["R3"], "a refusal then a release of the increment, with no session-ended or exiting turn-ended line, is a back-off; a release before the refusal ends nothing");
    assert.deepEqual(backOffsOf(cloudBackedOff), [{
      yieldingSession: "R1", yieldingIncrement: cloudA,
      contested: { kind: "increment", id: cloudA, title: "Cloud A" }, holder: "holder-cloud",
      unattributed: {
        tokens: "session R1 has no transcript stored in the log",
        dollars: "session R1 has no transcript stored in the log",
      },
    }]);
    const cloudOther = cloudRows.get(cloudB)!;
    assert.deepEqual(cloudOther.sessions, ["R2"], "a release of another increment is not this increment's ending");
    assert.deepEqual(backOffsOf(cloudOther), []);
    const cloudFirst = cloudRows.get(cloudC)!;
    assert.deepEqual(cloudFirst.sessions, ["R5"], "a session whose only line on the increment is a refusal at its first claim is not one of its sessions; one that claims after the refusal is");
    assert.deepEqual(backOffsOf(cloudFirst), [{
      yieldingSession: "R4", yieldingIncrement: cloudC,
      contested: { kind: "capability", id: emailForm, title: "Email form" }, holder: "holder-cloud-first",
      unattributed: {
        tokens: "session R4 has no transcript stored in the log",
        dollars: "session R4 has no transcript stored in the log",
      },
    }], "the refused-at-first-claim session is the increment's only back-off; the one that claimed after its refusal is not");
  });
});

test("20.10 · a keyed red is joined to the session whose fix-started line carries its fix key and increment after it, and discounted only when that session backed off; a session merely named like a fix, an ordinary session, a key on another increment and a fix-started line before the red join nothing", async () => {
  await withWorld(async ({ log, library, project, inc }) => {
    const hook = { source: "hook", folder: "/work", harness: "claude-code" } as const;
    const append = (session: string, line: Record<string, unknown>, at: string) => log.append(project, { ...hook, session, ...line } as NewLine, { at });

    await append("pull-request-5", { kind: "pr-red", pr: 5, increment: inc.built, conflict: false, checks: ["test"], fix: "5-k1" }, "2026-11-10T01:00:00.000Z");
    await append("K", { kind: "fix-started", pr: 5, increment: inc.built, fix: "5-k1" }, "2026-11-10T01:00:30.000Z");
    await append("K", { kind: "claim-refused", increment: inc.built, holder: "holder-lane", reason: "yield" }, "2026-11-10T01:01:00.000Z");
    await append("K", { kind: "session-ended", reason: "backed off" }, "2026-11-10T01:02:00.000Z");

    await append("pull-request-8", { kind: "pr-red", pr: 8, increment: inc.sharedA, conflict: false, checks: ["test"], fix: "8-k2" }, "2026-11-12T04:00:00.000Z");
    await append("N", { kind: "session-named", title: "Fix PR #8, session 1" }, "2026-11-12T04:00:30.000Z");
    await append("N", { kind: "claim-refused", increment: inc.sharedA, holder: "holder-named", reason: "yield" }, "2026-11-12T04:01:00.000Z");
    await append("N", { kind: "session-ended", reason: "backed off" }, "2026-11-12T04:02:00.000Z");
    await append("O", { kind: "session-started", how: "startup" }, "2026-11-12T04:03:00.000Z");
    await append("O", { kind: "claim-refused", increment: inc.sharedA, holder: "holder-ordinary", reason: "yield" }, "2026-11-12T04:04:00.000Z");
    await append("O", { kind: "session-ended", reason: "backed off" }, "2026-11-12T04:05:00.000Z");

    await append("Y", { kind: "fix-started", pr: 9, increment: inc.sharedB, fix: "9-k5" }, "2026-11-11T09:00:00.000Z");
    await append("pull-request-9", { kind: "pr-red", pr: 9, increment: inc.sharedB, conflict: false, checks: ["test"], fix: "9-k4" }, "2026-11-11T09:10:00.000Z");
    await append("Z", { kind: "fix-started", pr: 9, increment: inc.built, fix: "9-k4" }, "2026-11-11T09:11:00.000Z");
    await append("Z", { kind: "claim-refused", increment: inc.sharedB, holder: "holder-other", reason: "yield" }, "2026-11-11T09:12:00.000Z");
    await append("Z", { kind: "session-ended", reason: "backed off" }, "2026-11-11T09:13:00.000Z");
    await append("pull-request-9", { kind: "pr-red", pr: 9, increment: inc.sharedB, conflict: false, checks: ["test"], fix: "9-k5" }, "2026-11-11T10:00:00.000Z");
    await append("Y", { kind: "claim-refused", increment: inc.sharedB, holder: "holder-early", reason: "yield" }, "2026-11-11T10:01:00.000Z");
    await append("Y", { kind: "session-ended", reason: "backed off" }, "2026-11-11T10:02:00.000Z");

    const rows = await laneRows({ log, library, project }, { from: "2026-11-01", to: "2026-11-30" });
    const by = new Map(rows.map((one) => [one.increment, one]));
    assert.equal(by.get(inc.built)!.fixSessions, 0, "the fix session its key names backed off, though nothing in its name says it is a fix");
    assert.equal(by.get(inc.sharedA)!.fixSessions, 1, "a session named like the fix and an ordinary session that backed off discount a keyed red with no fix-started line for it: neither");
    assert.equal(by.get(inc.sharedB)!.fixSessions, 2, "a fix-started line of another increment, or from before the red, joins nothing");
  });
});

test("20.11 · lane rows exclude reviews from deduplicated, non-backed-off fix sessions and expose review sessions and fix sessions per distinct red and pull request", async () => {
  await withWorld(async ({ log, library, project, inc }) => {
    const hook = { source: "hook", folder: "/work", harness: "claude-code" } as const;
    const append = (session: string, line: Record<string, unknown>, at: string) => log.append(project, { ...hook, session, ...line } as NewLine, { at });
    const red = (pr: number, increment: string, at: string, extra: Record<string, unknown> = {}) =>
      append(`pull-request-${pr}`, { kind: "pr-red", pr, increment, conflict: false, checks: ["test"], ...extra }, at);

    await red(5, inc.built, "2026-11-10T01:00:00.000Z", { head: "h1", fix: "5-k1" });
    await red(5, inc.built, "2026-11-10T01:10:00.000Z", { head: "h1", fix: "5-k1" });
    await append("K", { kind: "fix-started", pr: 5, increment: inc.built, fix: "5-k1" }, "2026-11-10T01:20:00.000Z");
    await append("K", { kind: "claim-refused", increment: inc.built, holder: "holder-k", reason: "yield" }, "2026-11-10T01:21:00.000Z");
    await append("K", { kind: "session-ended", reason: "backed off" }, "2026-11-10T01:22:00.000Z");
    await red(5, inc.built, "2026-11-10T02:00:00.000Z", { head: "h1", fix: "5-k2" });
    await append("F", { kind: "fix-started", pr: 5, increment: inc.built, fix: "5-k2" }, "2026-11-10T02:01:00.000Z");
    await red(5, inc.built, "2026-11-10T03:00:00.000Z", { head: "h2", fix: "5-k3" });
    await append("G", { kind: "fix-started", pr: 5, increment: inc.built, fix: "5-k3" }, "2026-11-10T03:01:00.000Z");
    await red(5, inc.built, "2026-11-10T04:00:00.000Z", { head: "h2", review: true });
    await red(5, inc.built, "2026-11-10T05:00:00.000Z", { head: "h3", review: true });
    await red(5, inc.built, "2026-11-10T06:00:00.000Z", { fix: "5-k4" });
    await append("H", { kind: "fix-started", pr: 5, increment: inc.built, fix: "5-k4" }, "2026-11-10T06:01:00.000Z");
    await red(5, inc.built, "2026-11-10T07:00:00.000Z");
    await append("L", { kind: "session-named", title: "Fix PR #5, session 7" }, "2026-11-10T07:01:00.000Z");

    await red(8, inc.sharedA, "2026-11-12T04:00:00.000Z", { head: "h8", fix: "8-k1" });
    await append("S", { kind: "fix-started", pr: 8, increment: inc.sharedA, fix: "8-k1" }, "2026-11-12T04:01:00.000Z");
    await red(9, inc.sharedA, "2026-11-12T05:00:00.000Z", { head: "h9", review: true });

    const rows = await laneRows({ log, library, project }, { from: "2026-11-01", to: "2026-11-30" });
    const by = new Map(rows.map((one) => [one.increment, one]));
    const measures = (id: string) => {
      const one = by.get(id)!;
      return [one.fixSessions, one.reviewSessions, one.fixSessionsPerRed, one.fixSessionsPerPullRequest];
    };
    assert.deepEqual(measures(inc.built), [4, 2, 0.8, 4], "the duplicated backed-off key counts once and discounts once; same-head fixes share one red, each headless line is its own red, and review lines count as reds but not fixes");
    assert.deepEqual(measures(inc.sharedA), [1, 1, 0.5, 0.5], "a review on a second pull request adds a red and a pull request, but no fix");
    assert.deepEqual(measures(inc.abandoned), [0, 0, undefined, undefined], "with no red, both ratios are unattributed rather than zero or infinity");
  });
});

test("20.11 · the text report prints per-lane median, middle half and range for review sessions, fix sessions per red and fix sessions per pull request beside fix sessions", () => {
  const text = measuresText([
    row("increment_a", { fixSessions: 4, reviewSessions: 2, fixSessionsPerRed: 0.8, fixSessionsPerPullRequest: 4 }),
    row("increment_b", { fixSessions: 1, reviewSessions: 1, fixSessionsPerRed: 0.5, fixSessionsPerPullRequest: 0.5 }),
    row("increment_c", { fixSessions: 0, reviewSessions: 0, fixSessionsPerRed: undefined, fixSessionsPerPullRequest: undefined }),
  ], { from: "2026-11-04", to: "2026-11-10" });
  const expected = [
    "    fix sessions: median 1, middle half 0.5–2.5, range 0–4 (3 of 3 lanes)",
    "    review sessions: median 1, middle half 0.5–1.5, range 0–2 (3 of 3 lanes)",
    "    fix sessions per red: median 0.7, middle half 0.6–0.7, range 0.5–0.8 (2 of 3 lanes)",
    "    fix sessions per pull request: median 2.3, middle half 1.4–3.1, range 0.5–4 (2 of 3 lanes)",
  ].join("\n");
  assert.ok(text.includes(expected), text);
});

test("20.9 · measuresText groups back-offs by contested capability or increment with counts, distinct holders, yielding increments and sessions, and each back-off's spend or unattribution", () => {
  const capability = { kind: "capability", id: "capability_c", title: "Email form" } as const;
  const capabilityBackOffs: BackOff[] = [
    {
      yieldingSession: "yield-a", yieldingIncrement: "increment_a", contested: capability, holder: "holder-a",
      tokens: 110, dollars: 1.25, unattributed: {},
    },
    {
      yieldingSession: "yield-b", yieldingIncrement: "increment_a", contested: capability, holder: "holder-b",
      tokens: 10, unattributed: { dollars: "no list price for claude-unreleased-9" },
    },
    {
      yieldingSession: "yield-c", yieldingIncrement: "increment_b", contested: capability, holder: "holder-a",
      unattributed: {
        tokens: "session yield-c has no transcript stored in the log",
        dollars: "session yield-c has no transcript stored in the log",
      },
    },
  ];
  const incrementBackOff: BackOff = {
    yieldingSession: "yield-d", yieldingIncrement: "increment_c",
    contested: { kind: "increment", id: "increment_c", title: "Abandoned" }, holder: "holder-d",
    tokens: 8, dollars: 0.5, unattributed: {},
  };
  const rows: MeasuredLaneRow[] = [
    { ...row("increment_a", {}), backOffs: capabilityBackOffs.slice(0, 2) },
    { ...row("increment_b", {}), backOffs: [capabilityBackOffs[2]!] },
    { ...row("increment_c", {}), backOffs: [incrementBackOff] },
  ];

  const text = measuresText(rows, { from: "2026-11-04", to: "2026-11-10" });
  const expected = [
    "Claim back-offs by contested part (report only):",
    "  Email form [capability_c] (capability): 3 back-offs; holders holder-a, holder-b; yielding increments increment_a, increment_b; yielding sessions yield-a, yield-b, yield-c",
    "    yield-a (increment_a) yielded to holder-a: 110 tokens, $1.25",
    "    yield-b (increment_a) yielded to holder-b: 10 tokens; dollars not attributed: no list price for claude-unreleased-9",
    "    yield-c (increment_b) yielded to holder-a: tokens not attributed: session yield-c has no transcript stored in the log; dollars not attributed: session yield-c has no transcript stored in the log",
    "  Abandoned [increment_c] (increment): 1 back-off; holders holder-d; yielding increments increment_c; yielding sessions yield-d",
    "    yield-d (increment_c) yielded to holder-d: 8 tokens, $0.50",
  ].join("\n");
  assert.ok(text.includes(expected), text);
  assert.match(text, /3 increments closed\./, "back-offs remain beside the lane reading, not extra lanes");
});

test("20.9 · the bare measures --json exposes the same contested-part groups and each row's backOffs with separate spend and unattribution", async () => {
  await withWorld(async ({ log, library, project, emailForm, inc }) => {
    const hook = { source: "hook", folder: "/work", harness: "claude-code" } as const;
    const yieldClaim = async (session: string, increment: string, holder: string, day: string, capability?: string) => {
      await log.append(project, { ...hook, session, kind: "claimed", increment, reason: "try" }, { at: `${day}T01:00:00.000Z` });
      await log.append(project, { ...hook, session, kind: "claim-refused", ...(capability === undefined ? { increment } : { capability, under: increment }), holder, reason: "yield" }, { at: `${day}T02:00:00.000Z` });
      await log.append(project, { ...hook, session, kind: "session-ended", reason: "backed off" }, { at: `${day}T03:00:00.000Z` });
    };
    await yieldClaim("A", inc.built, "holder-one", "2026-11-10", emailForm);
    await yieldClaim("B", inc.sharedA, "holder-two", "2026-11-11", emailForm);
    await yieldClaim("C", inc.sharedB, "holder-one", "2026-11-12", emailForm);
    await yieldClaim("D", inc.abandoned, "holder-three", "2026-11-13");
    await log.transcripts.store(project, "A", records([claudeLine("req_a", "claude-opus-5-5", { input: 100, output: 10 })]));
    await log.transcripts.store(project, "B", records([claudeLine("req_b", "claude-unreleased-9", { input: 7, output: 3 })]));
    await log.transcripts.store(project, "D", records([claudeLine("req_d", "claude-opus-5-5", { input: 7, output: 1 })]));

    const folder = mkdtempSync(path.join(tmpdir(), "measures-back-offs-"));
    try {
      const family = MEASURES_FAMILIES[0]!;
      const context = { log, library, project, session: "me", folder, server: {} as never, placeFiles: async () => [] };
      const answer = await family.bare!.act({ from: "2026-11-01", to: "2026-11-30", json: true }, context as never, {} as never);
      const report = JSON.parse(answer.text) as { rows: MeasuredLaneRow[]; backOffs: BackOffGroup[] };
      const capability = { kind: "capability", id: emailForm, title: "Email form" } as const;
      const a: BackOff = {
        yieldingSession: "A", yieldingIncrement: inc.built, contested: capability, holder: "holder-one",
        tokens: 110, dollars: 0.0006, unattributed: {},
      };
      const b: BackOff = {
        yieldingSession: "B", yieldingIncrement: inc.sharedA, contested: capability, holder: "holder-two",
        tokens: 10, unattributed: { dollars: "no list price for claude-unreleased-9" },
      };
      const c: BackOff = {
        yieldingSession: "C", yieldingIncrement: inc.sharedB, contested: capability, holder: "holder-one",
        unattributed: {
          tokens: "session C has no transcript stored in the log",
          dollars: "session C has no transcript stored in the log",
        },
      };
      const d: BackOff = {
        yieldingSession: "D", yieldingIncrement: inc.abandoned,
        contested: { kind: "increment", id: inc.abandoned, title: "Abandoned" }, holder: "holder-three",
        tokens: 8, dollars: 0.000048, unattributed: {},
      };
      assert.deepEqual(report.backOffs, [
        {
          contested: capability, count: 3, holders: ["holder-one", "holder-two"],
          yieldingIncrements: [inc.built, inc.sharedA, inc.sharedB].sort(), yieldingSessions: ["A", "B", "C"], backOffs: [a, b, c],
        },
        {
          contested: d.contested, count: 1, holders: ["holder-three"],
          yieldingIncrements: [inc.abandoned], yieldingSessions: ["D"], backOffs: [d],
        },
      ]);
      const by = new Map(report.rows.map((one) => [one.increment, one]));
      assert.deepEqual(by.get(inc.built)!.backOffs, [a]);
      assert.deepEqual(by.get(inc.sharedA)!.backOffs, [b]);
      assert.deepEqual(by.get(inc.sharedB)!.backOffs, [c]);
      assert.deepEqual(by.get(inc.abandoned)!.backOffs, [d]);
      assert.deepEqual(by.get(inc.unpriced)!.backOffs, []);
    } finally {
      await removeTemp(folder);
    }
  });
});

type PredictedLaneRow = LaneRow & { readonly prediction: Prediction };

interface Reading {
  readonly emailForm: string;
  readonly sender: string;
  readonly queue: string;
  readonly audit: string;
  readonly park: (title: string, spec: { readonly capabilities?: string[]; readonly noneNeeded?: string }) => Promise<string>;
  readonly after: (id: string) => Promise<string>;
  readonly read: (files: Record<number, string[] | undefined>) => Promise<readonly PredictedLaneRow[]>;
}

async function withReading(body: (reading: Reading, world: World) => Promise<void>): Promise<void> {
  await withWorld(async (world) => {
    const { library, log, project, signUp, mail, inc } = world;
    const queue = (await library.addCapability({ title: "Queue", story: mail })).id;
    const audit = (await library.addCapability({ title: "Audit", story: signUp })).id;
    const arc = (await workRecords(library).listIncrements()).find((one) => one.id === inc.built)!.fields.arc as string;
    const park: Reading["park"] = async (title, spec) => {
      return (await workRecords(library).addIncrement({ arc, title, objective: title, body: title, capabilities: spec.capabilities ?? [], ...(spec.noneNeeded === undefined ? {} : { noneNeeded: spec.noneNeeded }) })).id;
    };
    const after = async (id: string) => {
      const latest = Math.max(...(await library.history({ id })).map((entry) => Date.parse(entry.at)));
      mock.timers.setTime(latest + 2);
      return new Date(latest + 1).toISOString();
    };
    const table: Record<string, Partial<PlacedFile>> = {
      "packages/sign-up/src/form.ts": { story: { id: signUp, title: "Sign up" }, capability: world.emailForm },
      "packages/mail/src/send.ts": { story: { id: mail, title: "Mail" }, capability: world.sender },
      "packages/mail/src/send-more.ts": { story: { id: mail, title: "Mail" }, capability: world.sender },
      "packages/audit/src/log.ts": { story: { id: signUp, title: "Sign up" }, capability: audit },
      "packages/mail/README.md": { story: { id: mail, title: "Mail" } },
      "packages/mail/CHANGELOG.md": { story: { id: mail, title: "Mail" } },
      "packages/sign-up/README.md": { story: { id: signUp, title: "Sign up" } },
      "scripts/tidy.mjs": {},
    };
    const read: Reading["read"] = async (files) => {
      const rows = await laneRows({ log, library, project }, { from: "2026-12-01", to: "2026-12-01" }, {
        prFiles: async (pr) => files[pr],
        placeFiles: async (paths) => paths.filter((file) => table[file] !== undefined).map((file) => ({ file, path: file, ...table[file] })),
      });
      return rows as PredictedLaneRow[];
    };
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T09:00:00.000Z") });
    try {
      await body({ emailForm: world.emailForm, sender: world.sender, queue, audit, park, after, read }, world);
    } finally {
      mock.timers.reset();
    }
  });
}

async function closeOn(library: Library, id: string, pr?: number): Promise<void> {
  await workRecords(library).closeIncrement(id, pr === undefined ? { disposition: "withdrawn", note: "overtaken", date: "2026-12-01" } : { pr: `#${pr}`, disposition: "landed", date: "2026-12-01" });
}

function predicted(row: LaneRow | undefined): Prediction {
  const found = (row as PredictedLaneRow | undefined)?.prediction;
  assert.ok(found !== undefined, "the lane row carries its prediction reading");
  return found;
}

test("20.12 · a lane row names its predicted set as it stood before the first agent claim (the claiming session's own edits and the watcher's holds not counted), its claimed set without the watcher's holds, its touched set, the three overlaps and the claims found mid-work", async () => {
  await withReading(async ({ emailForm, sender, queue, audit, park, after, read }, { library, log, project }) => {
    const hook = { source: "hook", folder: "/work", harness: "claude-code" } as const;
    const watcher = { source: "tool", harness: "watcher" } as const;
    const stamp = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();

    const claimed = await park("Claimed", { capabilities: [emailForm] });
    await workRecords(library).editIncrement(claimed, { capabilities: [emailForm, sender] }, { actor: "owner", read: { capabilities: [emailForm] } });
    const holdAt = await after(claimed);
    await log.append(project, { ...watcher, session: "pull-request-31", kind: "claimed", increment: claimed, reason: "held for PR #31" }, { at: holdAt });
    await workRecords(library).editIncrement(claimed, { capabilities: [emailForm, sender, queue] }, { actor: "owner", read: { capabilities: [emailForm, sender] } });
    await workRecords(library).editIncrement(claimed, { capabilities: [emailForm, sender, queue, audit] }, { actor: "session:S", read: { capabilities: [emailForm, sender, queue] } });
    const claimAt = await after(claimed);
    await log.append(project, { ...hook, session: "S", kind: "claimed", increment: claimed, reason: "build it" }, { at: claimAt });
    await log.append(project, { ...hook, session: "S", kind: "claimed", capability: emailForm, under: claimed, reason: "write it" }, { at: stamp(claimAt, 1) });
    await log.append(project, { ...hook, session: "S", kind: "claimed", capability: audit, under: claimed, reason: "found mid-work" }, { at: stamp(claimAt, 2) });
    await log.append(project, { ...watcher, session: "pull-request-31", kind: "claimed", capability: queue, under: claimed, reason: "held for PR #31" }, { at: stamp(claimAt, 3) });
    await log.append(project, { ...watcher, session: "watcher", kind: "claimed", capability: sender, under: claimed, reason: "watching" }, { at: stamp(claimAt, 4) });
    await closeOn(library, claimed, 31);

    const unclaimed = await park("Unclaimed", { capabilities: [emailForm] });
    await workRecords(library).editIncrement(unclaimed, { capabilities: [emailForm, sender] }, { actor: "session:Z", read: { capabilities: [emailForm] } });
    await closeOn(library, unclaimed, 32);

    const unchecked = await park("Unchecked", {});
    await log.append(project, { ...hook, session: "S2", kind: "claimed", capability: sender, under: unchecked, reason: "found" });
    await closeOn(library, unchecked);

    const noFiles = await park("Unfound", { capabilities: [sender] });
    await log.append(project, { ...hook, session: "S3", kind: "claimed", capability: sender, under: noFiles, reason: "built" });
    await closeOn(library, noFiles, 33);

    const rows = await read({
      31: ["packages/sign-up/src/form.ts", "packages/mail/src/send.ts", "packages/mail/src/send-more.ts", "packages/mail/README.md", "scripts/tidy.mjs", "docs/notes.md"],
      32: ["packages/audit/src/log.ts"],
    });
    const by = new Map(rows.map((one) => [one.increment, one]));
    const sorted = (...ids: string[]) => ids.sort();

    assert.deepEqual(predicted(by.get(claimed)), {
      kind: "listed", predicted: sorted(emailForm, sender, queue), claimed: sorted(emailForm, audit), touched: sorted(emailForm, sender),
      storyOnlyFiles: 1, unownedFiles: 2, predictedClaimed: 1, touchedPredicted: 2, touchedClaimed: 1, foundMidWork: 1, held: true,
    });
    assert.deepEqual(predicted(by.get(unclaimed)), {
      kind: "listed", predicted: sorted(emailForm, sender), claimed: [], touched: [audit],
      storyOnlyFiles: 0, unownedFiles: 0, predictedClaimed: 0, touchedPredicted: 0, touchedClaimed: 0, foundMidWork: 0, held: false,
    });
    assert.deepEqual(predicted(by.get(unchecked)), { kind: "unchecked", predicted: [], claimed: [sender], predictedClaimed: 0, foundMidWork: 1 });
    assert.deepEqual(predicted(by.get(noFiles)), { kind: "listed", predicted: [sender], claimed: [sender], predictedClaimed: 1, foundMidWork: 0 });

    assert.deepEqual(summary.predictionSummary(rows), {
      increments: 4, listed: 3, noneNeeded: 0, unchecked: 1,
      predicted: 6, claimed: 3, predictedClaimed: 2, foundMidWork: 1,
      touched: 3, touchedPredicted: 2, touchedClaimed: 1, storyOnlyFiles: 1, unownedFiles: 2,
      judged: 2, held: 1,
    });
  });
});

function predictedRow(id: string, prediction: Prediction): LaneRow {
  return { ...row(id, {}), prediction } as LaneRow;
}

test("20.12 · the text report prints the window's prediction sums, the unchecked count apart, and the --json report holds the same sums under prediction", async () => {
  const rows = [
    predictedRow("increment_a", { kind: "listed", predicted: ["c1", "c2", "c3"], claimed: ["c1", "c4"], touched: ["c1", "c2"], storyOnlyFiles: 1, unownedFiles: 2, predictedClaimed: 1, touchedPredicted: 2, touchedClaimed: 1, foundMidWork: 1, held: true }),
    predictedRow("increment_b", { kind: "listed", predicted: ["c1", "c2"], claimed: [], touched: ["c9"], storyOnlyFiles: 0, unownedFiles: 0, predictedClaimed: 0, touchedPredicted: 0, touchedClaimed: 0, foundMidWork: 0, held: false }),
    predictedRow("increment_c", { kind: "unchecked", predicted: [], claimed: ["c2"], predictedClaimed: 0, foundMidWork: 1 }),
    predictedRow("increment_d", { kind: "listed", predicted: ["c2"], claimed: ["c2"], predictedClaimed: 1, foundMidWork: 0 }),
  ];
  const text = measuresText(rows, { from: "2026-12-01", to: "2026-12-01" });
  assert.match(text, /Capability prediction/);
  assert.match(text, /2 of 6 predicted were claimed/);
  assert.match(text, /2 of 3 claimed were predicted/);
  assert.match(text, /2 of 3 touched were predicted/);
  assert.match(text, /1 of 3 touched were claimed/);
  assert.match(text, /1\D{0,20}found mid-work|found mid-work\D{0,20}1\b/);
  assert.match(text, /1 of 2\D{0,40}held|held\D{0,40}1 of 2/);
  assert.match(text, /\b1 story-only files?|story-only files?:? 1\b/);
  assert.match(text, /\b2 unowned files?|unowned files?:? 2\b/);
  assert.match(text, /\b1 unchecked|unchecked:? 1\b/);

  await withWorld(async ({ log, library, project, emailForm }) => {
    const folder = mkdtempSync(path.join(tmpdir(), "measures-prediction-"));
    try {
      const family = MEASURES_FAMILIES[0]!;
      const context = { log, library, project, session: "me", folder, server: {} as never, placeFiles: async () => [] };
      const ask = { from: "2026-11-10", to: "2026-11-10" };
      const report = JSON.parse((await family.bare!.act({ ...ask, json: true }, context as never, {} as never)).text) as { rows: PredictedLaneRow[]; prediction: unknown };
      assert.deepEqual(report.rows.map((one) => one.prediction), [{ kind: "listed", predicted: [emailForm], claimed: [], predictedClaimed: 0, foundMidWork: 0 }]);
      assert.deepEqual(report.prediction, {
        increments: 1, listed: 1, noneNeeded: 0, unchecked: 0,
        predicted: 1, claimed: 0, predictedClaimed: 0, foundMidWork: 0,
        touched: 0, touchedPredicted: 0, touchedClaimed: 0, storyOnlyFiles: 0, unownedFiles: 0,
        judged: 0, held: 0,
      });
      assert.match((await family.bare!.act({ ...ask, json: false }, context as never, {} as never)).text, /0 of 1 predicted were claimed/);
    } finally {
      await removeTemp(folder);
    }
  });
});

test("20.13 · a none-needed increment whose merged change touched no capability holds, one that touched a capability does not, and an unchecked or unattributed one is neither, the window counting those judged and held", async () => {
  await withReading(async ({ sender, park, read }, { library }) => {
    const none = await park("None", { noneNeeded: "library-only change" });
    await closeOn(library, none, 41);
    const wrong = await park("Wrong", { noneNeeded: "docs only" });
    await closeOn(library, wrong, 42);
    const lost = await park("Lost", { noneNeeded: "research" });
    await closeOn(library, lost, 43);
    const unchecked = await park("Unchecked", {});
    await closeOn(library, unchecked, 44);

    const rows = await read({ 41: ["docs/notes.md"], 42: ["packages/mail/src/send.ts"], 43: undefined, 44: ["docs/notes.md"] });
    const by = new Map(rows.map((one) => [one.increment, one]));

    assert.deepEqual(predicted(by.get(none)), {
      kind: "none-needed", reason: "library-only change", predicted: [], claimed: [], touched: [],
      storyOnlyFiles: 0, unownedFiles: 1, predictedClaimed: 0, touchedPredicted: 0, touchedClaimed: 0, foundMidWork: 0, held: true,
    });
    assert.deepEqual(predicted(by.get(wrong)), {
      kind: "none-needed", reason: "docs only", predicted: [], claimed: [], touched: [sender],
      storyOnlyFiles: 0, unownedFiles: 0, predictedClaimed: 0, touchedPredicted: 0, touchedClaimed: 0, foundMidWork: 0, held: false,
    });
    assert.deepEqual(predicted(by.get(lost)), { kind: "none-needed", reason: "research", predicted: [], claimed: [], predictedClaimed: 0, foundMidWork: 0 });
    assert.deepEqual(predicted(by.get(unchecked)), {
      kind: "unchecked", predicted: [], claimed: [], touched: [], storyOnlyFiles: 0, unownedFiles: 1, predictedClaimed: 0, touchedPredicted: 0, touchedClaimed: 0, foundMidWork: 0,
    });

    assert.deepEqual(summary.predictionSummary(rows), {
      increments: 4, listed: 0, noneNeeded: 3, unchecked: 1,
      predicted: 0, claimed: 0, predictedClaimed: 0, foundMidWork: 0,
      touched: 1, touchedPredicted: 0, touchedClaimed: 0, storyOnlyFiles: 0, unownedFiles: 1,
      judged: 2, held: 1,
    });
  });
});

test("20.14 · changed files placed only in a story, or in no story or no placement, are counted apart per lane and summed over the window, and never enter the touched set", async () => {
  await withReading(async ({ emailForm, park, read }, { library }) => {
    const mixed = await park("Mixed", { capabilities: [emailForm] });
    await closeOn(library, mixed, 51);
    const storyOnly = await park("Story only", { capabilities: [emailForm] });
    await closeOn(library, storyOnly, 52);

    const rows = await read({
      51: ["packages/mail/README.md", "packages/mail/CHANGELOG.md", "scripts/tidy.mjs", "docs/notes.md", "packages/sign-up/src/form.ts"],
      52: ["packages/sign-up/README.md"],
    });
    const by = new Map(rows.map((one) => [one.increment, one]));
    const mine = predicted(by.get(mixed));
    assert.deepEqual([mine.touched, mine.storyOnlyFiles, mine.unownedFiles], [[emailForm], 2, 2], "a story-only file and an unplaced one add to neither the touched set nor each other");
    const other = predicted(by.get(storyOnly));
    assert.deepEqual([other.touched, other.storyOnlyFiles, other.unownedFiles], [[], 1, 0]);

    const sums = summary.predictionSummary(rows);
    assert.deepEqual([sums.storyOnlyFiles, sums.unownedFiles, sums.touched], [3, 2, 1]);
  });
});
