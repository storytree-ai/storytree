import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { connect, useStoryKinds, type Library } from "@storytree/library";
import { recordFriction } from "@storytree/friction";
import { frictionParts } from "@storytree/friction/closing";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { openActivityLog, type ActivityLog } from "@storytree/session-management";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";

import { learnInDrain, type LearnerWorld } from "./learner.js";
import type { Surfaces } from "./learn.js";

const agent = ["agent"] as const;
const surfaces: Surfaces = {
  commands: [{ verb: "storytree adr pull", consumers: agent }, { verb: "storytree quality graduate", consumers: agent }],
  tools: [{ verb: "quality_brief", consumers: agent }],
  twins: [],
};

async function inProject(words: readonly string[], body: (world: LearnerWorld, library: Library) => Promise<void>, sessions = 100): Promise<void> {
  const project = `t-${randomBytes(4).toString("hex")}`;
  const undo = useStoryKinds(frictionParts);
  const storytree = await connect({ url: testServerUrl() });
  const log: ActivityLog = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    try {
      const wants = await workRecords(library).createArc({ title: "Doors", intent: "Measure the doors", endState: "Measured" });
      const cuts = await workRecords(library).createArc({ title: "Prune the front doors", intent: "Prune", endState: "Pruned" });
      const now = new Date("2026-11-20T00:00:00.000Z");
      const day = (offset: number) => new Date(now.getTime() - offset * 24 * 60 * 60 * 1000).toISOString();
      const common = { harness: "claude-code", source: "tool", machine: "box" } as const;
      await log.append(project, { ...common, session: "drain-0", kind: "door-mounted", verbs: [...surfaces.commands, ...surfaces.tools].map(({ verb }) => verb) }, { at: day(40) });
      for (let index = 0; index < sessions; index += 1) {
        const word = words[Math.floor(index / 12)];
        const line = word === undefined
          ? { verb: "storytree adr pull", outcome: "answered" as const }
          : { verb: "storytree", outcome: "unknown" as const, word };
        await log.append(project, { ...common, session: `s${index}`, kind: "door-answered", door: "command", next: [], ...line }, { at: day(27.5 - index * 0.27) });
      }
      await body({ log, project, library, surfaces, arcs: { wants: wants.id, cuts: cuts.id }, now, caller: { session: "drain-1", harness: "claude-code" } }, library);
    } finally {
      await library.close();
    }
  } finally {
    await log.close();
    await storytree.close();
    await dropTestDatabases([`storytree_${project}`]);
    undo();
  }
}

const NONE_OVER_28_DAYS = "  No verb judged over 28 days: disuse needs 28 days of lines and 100 sessions.";

const reviewTitle = (group: string) => `Review the unused verbs in ${group}`;
const CUT_TITLES = [reviewTitle("storytree quality"), reviewTitle("the tools with no command")];

async function queuedOn(world: LearnerWorld, library: Library) {
  return (await workRecords(library).listIncrements()).filter((increment) => increment.fields.arc === world.arcs.cuts);
}

const titlesOf = (increments: readonly { readonly fields: { readonly title: string } }[]) => increments.map((increment) => increment.fields.title).sort();

async function mountedLongAgo(world: LearnerWorld, ...verbs: string[]): Promise<void> {
  await world.log.append(world.project, { session: "drain-0", source: "tool", kind: "door-mounted", verbs }, { at: new Date(world.now.getTime() - 40 * 24 * 60 * 60 * 1000).toISOString() });
}

async function inUse(world: LearnerWorld, from: string, to: string, sessions: number): Promise<void> {
  const step = (Date.parse(to) - Date.parse(from)) / sessions;
  for (let index = 0; index < sessions; index += 1) {
    await world.log.append(world.project, { session: `use-${from}-${index}`, harness: "claude-code", source: "tool", kind: "door-answered", door: "command", verb: "storytree adr pull", outcome: "answered", next: [] }, { at: new Date(Date.parse(from) + index * step).toISOString() });
  }
}

async function askedEarlier(world: LearnerWorld, library: Library, group: string, verbs: string) {
  return workRecords(library).raiseQuestion({
    arc: world.arcs.cuts,
    title: `Cut, keep or merge the unused verbs in ${group}?`,
    stakes: "Each one kept is another name every agent reads.",
    statement: `Should these verbs in ${group} be cut, kept, or merged into a sibling? ${verbs}.`,
    context: "The doors learner found them in the friction drain.",
    options: "Cut, keep or merge.",
  });
}

const REVIEW_INSTRUCTIONS = [
  /accepted decisions?/i, /standing process/i,
  /\bcut\b/i, /\bkeep\b/i, /\bmerge\b/i,
  /time range/i, /base[- ]set/i,
  /\bretire/i, /\brehome/i, /\bcontracts?\b/i, /same plan change/i,
  /\b(Mick|owner)\b/, /discrepanc/i, /\btool\b[^.]*\bcommand stays\b/i,
];

test("14.12 · the drain files a want as friction and queues each cut group as one review increment held on nothing, raising no question; a second drain queues nothing more, and a project without the arcs learns nothing", async () => {
  await inProject(["plan"], async (world, library) => {
    const paired: Surfaces = {
      commands: [...surfaces.commands, { verb: "storytree adr list", consumers: agent }],
      tools: [...surfaces.tools, { verb: "adr_list", consumers: agent }],
      twins: [{ command: "storytree adr list", tool: "adr_list" }],
    };
    await mountedLongAgo(world, "storytree adr list", "adr_list");
    const drain = { ...world, surfaces: paired };
    assert.deepEqual(await learnInDrain({ ...drain, arcs: { wants: "arc_000000000000", cuts: world.arcs.cuts } }), [], "a project without the arcs learns nothing");
    assert.equal((await library.list("friction")).length, 0);
    assert.deepEqual(await workRecords(library).listIncrements(), []);

    const first = await learnInDrain(drain);
    const filed = (await library.list("friction")).filter((friction) => friction.fields.title === 'Agents type "storytree plan", which no command answers');
    assert.equal(filed.length, 1, first.join("\n"));
    assert.match(filed[0]?.fields.statement ?? "", new RegExp(world.arcs.wants), "it names the arc that measures the doors");
    const queued = await queuedOn(world, library);
    assert.deepEqual(titlesOf(queued), [reviewTitle("storytree adr"), ...CUT_TITLES], first.join("\n"));
    assert.deepEqual(await workRecords(library).questions(world.arcs.cuts), [], "no question is raised");
    for (const { fields } of queued) {
      assert.equal(fields.status, "proposal", fields.title);
      assert.deepEqual(fields.heldOn ?? [], [], fields.title);
      assert.notEqual((fields.noneNeeded ?? "").trim(), "", fields.title);
      for (const instruction of REVIEW_INSTRUCTIONS) assert.match(fields.body, instruction, fields.title);
    }
    for (const [group, names] of [["storytree adr", ["storytree adr list", "adr_list"]], ["storytree quality", ["storytree quality graduate"]], ["the tools with no command", ["quality_brief"]]] as const) {
      const objective = queued.find(({ fields }) => fields.title === reviewTitle(group))!.fields.objective;
      for (const name of names) assert.ok(objective.includes(`\`${name}\``), `${group}: ${objective}`);
    }

    await learnInDrain(drain);
    assert.equal((await library.list("friction")).length, 1, "a second drain files no second want");
    assert.deepEqual(await workRecords(library).questions(world.arcs.cuts), [], "a second drain raises no question either");
    assert.deepEqual((await queuedOn(world, library)).map(({ id }) => id).sort(), queued.map(({ id }) => id).sort(), "a second drain queues no second review");
  });
});

test("14.12 · a verb whose review closed is queued again only once its own range has wholly passed since the closing day, and one an earlier settled question names never is", async () => {
  await inProject([], async (world, library) => {
    const ranged: Surfaces = {
      ...surfaces,
      commands: [...surfaces.commands, { verb: "storytree adr list", consumers: agent, range: { days: 7, why: "every landing runs it" } }, { verb: "storytree feedback show", consumers: agent }],
    };
    await mountedLongAgo(world, "storytree adr list", "storytree feedback show");
    await inUse(world, "2026-11-13T00:00:00.000Z", "2026-11-19T00:00:00.000Z", 100);
    const asked = await askedEarlier(world, library, "storytree feedback", "storytree feedback show");
    await workRecords(library).settleQuestion(asked.id, { answer: "Keep it." });
    const drainAt = async (at: string) => {
      const said = await learnInDrain({ ...world, surfaces: ranged, now: new Date(at) });
      return { queued: titlesOf(await queuedOn(world, library)), said: said.join("\n") };
    };
    const all = [reviewTitle("storytree adr"), ...CUT_TITLES];

    const first = await drainAt(world.now.toISOString());
    assert.deepEqual(first.queued, all, first.said);
    for (const review of await queuedOn(world, library)) await workRecords(library).closeIncrement(review.id, { disposition: "landed", date: "2026-11-20", note: "Reviewed: each verb is kept." });
    await inUse(world, "2026-11-21T00:00:00.000Z", "2026-11-28T00:00:00.000Z", 150);

    const sixDays = await drainAt("2026-11-27T12:00:00.000Z");
    assert.deepEqual(sixDays.queued, all, `the 7 days after the closing day have not passed:\n${sixDays.said}`);
    const week = await drainAt("2026-11-28T12:00:00.000Z");
    const again = [reviewTitle("storytree adr"), ...all];
    assert.deepEqual(week.queued, again, week.said);
    const open = (await queuedOn(world, library)).filter(({ fields }) => fields.status !== "closed");
    assert.deepEqual(open.map(({ fields }) => fields.title), [reviewTitle("storytree adr")]);
    assert.ok(open[0]!.fields.objective.includes("`storytree adr list`"), open[0]!.fields.objective);

    const short = await drainAt("2026-12-18T12:00:00.000Z");
    assert.deepEqual(short.queued, again, `the 28 days after the closing day have not passed:\n${short.said}`);
    const month = await drainAt("2026-12-19T12:00:00.000Z");
    assert.deepEqual(month.queued, [...again, ...CUT_TITLES].sort(), month.said);
  });
});

test("14.12 · a verb is matched by its exact name: a pair and a ranged verb an earlier question names are not queued, and one named only as the start of a longer name an open question or review holds gets a review of its own naming only it", async () => {
  await inProject([], async (world, library) => {
    const command = (verb: string) => ({ verb, consumers: agent });
    const before: Surfaces = {
      commands: ["storytree adr pull", "storytree quality graduate-all", "storytree quality ledger", "storytree quality ledger-all", "storytree quality risk"].map(command),
      tools: [...surfaces.tools, { verb: "quality_risk", consumers: agent }],
      twins: [{ command: "storytree quality risk", tool: "quality_risk" }],
    };
    const after: Surfaces = { ...before, commands: [...before.commands, command("storytree quality graduate")] };
    await mountedLongAgo(world, "storytree quality graduate", "storytree quality graduate-all", "storytree quality ledger", "storytree quality ledger-all", "storytree quality risk", "quality_risk");
    await askedEarlier(world, library, "storytree quality", "storytree quality risk / quality_risk (no call in 7 days across 124 sessions); storytree quality ledger-all (no call in 7 days across 124 sessions)");

    const said = await learnInDrain({ ...world, surfaces: before });
    const first = await queuedOn(world, library);
    assert.deepEqual(titlesOf(first), CUT_TITLES, said.join("\n"));
    const quality = first.find(({ fields }) => fields.title === reviewTitle("storytree quality"))!.fields;
    for (const name of ["storytree quality graduate-all", "storytree quality ledger"]) assert.ok(quality.objective.includes(`\`${name}\``), quality.objective);
    assert.doesNotMatch(`${quality.objective}\n${quality.body}`, /storytree quality ledger-all|storytree quality risk|quality_risk/);

    const later = await learnInDrain({ ...world, surfaces: after });
    const added = (await queuedOn(world, library)).filter(({ id }) => !first.some((earlier) => earlier.id === id));
    assert.deepEqual(titlesOf(added), [reviewTitle("storytree quality")], later.join("\n"));
    const { objective, body } = added[0]!.fields;
    assert.ok(objective.includes("`storytree quality graduate`"), objective);
    assert.doesNotMatch(`${objective}\n${body}`, /storytree quality (graduate-all|ledger|risk)|quality_risk/);
  });
});

test("14.13 · a want is filed on the learner's own branch, so it never spends the landing session's three, and one past the learner's three waits while the rest of the step runs", async () => {
  await inProject(["plan", "story", "wait", "contract"], async (world, library) => {
    const said = await learnInDrain(world);
    const filed = await library.list("friction");
    assert.deepEqual(filed.map((friction) => friction.fields.provenance?.branch), ["(doors learner)", "(doors learner)", "(doors learner)"], said.join("\n"));
    assert.ok(said.includes("  1 more want waits for a later drain: the learner has filed its three for today."), said.join("\n"));
    assert.deepEqual(titlesOf(await queuedOn(world, library)), CUT_TITLES, "the cut groups are handed to a review all the same");
    const own = { title: "A session's own", description: "Its own.", statement: "Its own.", evidence: "`pnpm test` failed", impact: "Slow." };
    for (const branch of ["claude/lane", "claude/lane", "claude/lane"]) await recordFriction(library, { ...own, branch });
    assert.equal((await library.list("friction")).length, 6);
  });
});

test("14.15 · the drain writes a word's pointer line once, with its evidence, and its fallback line once; a second drain writes neither again", async () => {
  await inProject([], async (world) => {
    const common = { harness: "claude-code", source: "tool" as const, kind: "door-answered" as const, door: "command" as const, next: [] as string[] };
    const minute = (offset: number) => new Date(world.now.getTime() + offset * 60 * 1000).toISOString();
    for (let index = 0; index < 6; index += 1) {
      await world.log.append(world.project, { ...common, session: `show-${index}`, verb: "storytree adr", outcome: "unknown", word: "show", next: ["storytree adr pull"] }, { at: minute(-60 + index * 2) });
      await world.log.append(world.project, { ...common, session: `show-${index}`, verb: "storytree adr pull", outcome: "answered" }, { at: minute(-59 + index * 2) });
    }
    const pointers = () => world.log.lines(world.project, { kinds: ["door-pointer"] });

    const said = await learnInDrain(world);
    const written = await pointers();
    assert.deepEqual(written.map((line) => line.kind === "door-pointer" && { where: line.where, word: line.word, to: line.to, session: line.session }), [
      { where: "storytree adr", word: "show", to: "storytree adr pull", session: world.caller.session },
    ], said.join("\n"));
    assert.match(written[0]?.kind === "door-pointer" ? written[0].evidence : "", /"storytree adr show" refused as unknown 6 times in 6 sessions; hints followed: storytree adr pull 6/);
    await learnInDrain(world);
    assert.equal((await pointers()).length, 1, "a second drain writes no second pointer");

    for (let index = 0; index < 6; index += 1) {
      await world.log.append(world.project, { ...common, session: `pointed-${index}`, verb: "storytree adr pull", outcome: "refused", word: "show", pointedFrom: "storytree adr" }, { at: minute(1 + index) });
    }
    const later = { ...world, now: new Date(world.now.getTime() + 60 * 60 * 1000) };
    await learnInDrain(later);
    const fallen = await pointers();
    assert.deepEqual(fallen.map((line) => line.kind === "door-pointer" && line.to), ["storytree adr pull", undefined], "the pointer falls back");
    await learnInDrain(later);
    assert.equal((await pointers()).length, 2, "a second drain writes no second fallback");
  });
});

test("14.16 · a drain a week or more after the last doors check reads the trailing week and files at most three standing-out items, skipping what the learner filed or handed to a review, and records the check; a drain within the week does nothing", async () => {
  await inProject([], async (world, library) => {
    const common = { harness: "claude-code", source: "tool" as const, kind: "door-answered" as const, door: "command" as const };
    const hour = (offset: number) => new Date(world.now.getTime() - offset * 60 * 60 * 1000).toISOString();
    for (let index = 0; index < 10; index += 1) {
      await world.log.append(world.project, { ...common, session: `guess-${index}`, verb: "storytree", outcome: "unknown", word: index < 6 ? "story" : "wait", next: [] }, { at: hour(100 - index) });
    }
    for (let index = 0; index < 26; index += 1) {
      await world.log.append(world.project, { ...common, session: "hinted", verb: "storytree adr pull", outcome: "answered", next: index < 25 ? ["storytree quality graduate"] : [] }, { at: hour(50 - index) });
    }
    const checks = async () => (await world.log.lines(world.project, { kinds: ["door-checked"] })).map((line) => (line.kind === "door-checked" ? [...line.filed].sort() : []));
    const checked = async () => (await library.list("friction")).filter((friction) => friction.fields.provenance?.branch === "(doors check)");

    const said = await learnInDrain(world);
    const first = await checked();
    assert.deepEqual(first.map((friction) => friction.fields.title).sort(), [
      'Agents rarely take the hint "storytree quality graduate"',
      'Agents type "storytree story", which no command answers',
      "No agent called these verbs in storytree quality for 28 days",
    ], said.join("\n"));
    assert.deepEqual(await checks(), [first.map((friction) => friction.id).sort()], "the check is recorded with what it filed");
    assert.ok(said.includes("  More stood out than the 3 a check files; the rest wait for next week's."), said.join("\n"));

    const again = await learnInDrain({ ...world, now: new Date(world.now.getTime() + 6 * 24 * 60 * 60 * 1000) });
    assert.equal((await checks()).length, 1, "a drain within the week checks nothing");
    assert.ok(again.some((line) => line.includes("the next weekly check is due from 2026-11-27")), again.join("\n"));

    const week = new Date(world.now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const later = await learnInDrain({ ...world, now: week });
    assert.equal((await checked()).length, 3, later.join("\n"));
    assert.ok(later.includes("  The rest wait for next week's check: the check has filed its three for today."), later.join("\n"));
    assert.deepEqual(await checks(), [first.map((friction) => friction.id).sort(), []], "a check that filed nothing is still recorded");
    await learnInDrain({ ...world, now: new Date(week.getTime() + 24 * 60 * 60 * 1000) });
    assert.equal((await checks()).length, 2, "and it counts as the week's check");
  }, 50);
});

test("14.16 · the weekly check files a group's unused verbs with another range as an item of their own naming its days, apart from the 28-day ones", async () => {
  await inProject([], async (world, library) => {
    const ranged: Surfaces = {
      ...surfaces,
      commands: [...surfaces.commands, { verb: "storytree quality ledger", consumers: agent, range: { days: 7, why: "every landing runs it" } }],
    };
    await world.log.append(world.project, { session: "drain-0", source: "tool", kind: "door-mounted", verbs: ["storytree quality ledger"] }, { at: new Date(world.now.getTime() - 40 * 24 * 60 * 60 * 1000).toISOString() });
    await world.log.append(world.project, { session: "recent", harness: "claude-code", source: "tool", kind: "door-answered", door: "command", verb: "storytree adr pull", outcome: "answered", next: [] }, { at: new Date(world.now.getTime() - 6.9 * 24 * 60 * 60 * 1000).toISOString() });
    const said = await learnInDrain({ ...world, surfaces: ranged });
    const filed = (await library.list("friction")).filter((friction) => friction.fields.provenance?.branch === "(doors check)");
    const of = (title: string) => filed.find((friction) => friction.fields.title === title);
    assert.deepEqual(filed.map((friction) => friction.fields.title).sort(), [
      "No agent called these verbs in storytree quality for 28 days",
      "No agent called these verbs in storytree quality for 7 days",
      "No agent called these verbs in the tools with no command for 28 days",
    ], said.join("\n"));
    const own = of("No agent called these verbs in storytree quality for 7 days")!.fields;
    const ownText = [own.description, own.statement, own.evidence].join("\n");
    assert.match(own.statement, /storytree quality ledger/);
    assert.match(own.evidence, /storytree quality ledger/);
    assert.match(own.statement, /\b7 days\b/);
    assert.doesNotMatch(ownText, /28|graduate/);
    const month = of("No agent called these verbs in storytree quality for 28 days")!.fields;
    assert.match(month.statement, /storytree quality graduate/);
    assert.doesNotMatch(month.statement, /ledger/);
  }, 50);
});

test("14.16 · the weekly check files no unused-verbs item for a verb handed to a review, while it is open or after it recently closed", async () => {
  await inProject([], async (world, library) => {
    const checks = async () => (await world.log.lines(world.project, { kinds: ["door-checked"] })).length;
    const unused = async () => titlesOf(await library.list("friction")).filter((title) => title.startsWith("No agent called these verbs"));

    const said = await learnInDrain(world);
    assert.equal(await checks(), 1, said.join("\n"));
    assert.deepEqual(await unused(), [], said.join("\n"));
    const queued = await queuedOn(world, library);
    assert.deepEqual(titlesOf(queued), CUT_TITLES, said.join("\n"));

    for (const review of queued) await workRecords(library).closeIncrement(review.id, { disposition: "landed", date: "2026-11-20", note: "Reviewed: each verb is kept." });
    const week = await learnInDrain({ ...world, now: new Date("2026-11-27T00:00:00.000Z") });
    assert.equal(await checks(), 2, week.join("\n"));
    assert.deepEqual(await unused(), [], week.join("\n"));
  });
});

test("14.19 · the drain writes the verbs it sees mounted for the first time as a door-mounted line, once, and a verb first seen inside the window is not raised for a cut", async () => {
  await inProject([], async (world, library) => {
    const born = { verb: "storytree session archive", consumers: agent };
    const said = await learnInDrain({ ...world, surfaces: { ...world.surfaces, commands: [...world.surfaces.commands, born] } });
    const mounted = async () => (await world.log.lines(world.project, { kinds: ["door-mounted"] })).map((line) => (line.kind === "door-mounted" ? { verbs: line.verbs, at: new Date(line.at).toISOString() } : undefined));
    assert.deepEqual((await mounted()).slice(1), [{ verbs: ["storytree session archive"], at: world.now.toISOString() }], said.join("\n"));
    const queued = await queuedOn(world, library);
    assert.deepEqual(titlesOf(queued), CUT_TITLES, "the verbs seen before the window are handed to a review");
    for (const { fields } of queued) assert.doesNotMatch(`${fields.objective}\n${fields.body}`, /storytree session archive/, "the new one is not");
    await learnInDrain({ ...world, surfaces: { ...world.surfaces, commands: [...world.surfaces.commands, born] } });
    assert.equal((await mounted()).length, 2, "a second drain writes no second line for it");
  });
});

test("14.20 · the drain's learner reads each distinct time range its verbs are judged over, 28 days always among them, as one door tally of the log, never every door-answered line, and learns the same lesson from it", async () => {
  await inProject(["plan"], async (world, library) => {
    await world.log.append(world.project, { session: "drain-0", source: "tool", kind: "door-checked", since: world.now.toISOString(), until: world.now.toISOString(), filed: [] }, { at: world.now.toISOString() });
    const log: LearnerWorld["log"] = {
      ...world.log,
      append: (project, line, options) => world.log.append(project, line, options),
      doorTally: (project, since) => world.log.doorTally(project, since),
      lines: (project, filter) => {
        if (filter.kinds.includes("door-answered")) throw new Error("the learner read every door-answered line");
        return world.log.lines(project, filter);
      },
    };
    const said = await learnInDrain({ ...world, log });
    assert.match(said[0] ?? "", /from 100 sessions over 28 days/, said.join("\n"));
    assert.equal((await library.list("friction")).filter((friction) => friction.fields.title === 'Agents type "storytree plan", which no command answers').length, 1, said.join("\n"));
    assert.deepEqual(titlesOf(await queuedOn(world, library)), CUT_TITLES, "the cut groups are judged from the tally's calls");
  });
});

test("14.20 · the drain reads one door tally for each distinct range up to 180 days that a judged verb declares, and says which verbs' ranges the lines do not cover", async () => {
  await inProject([], async (world) => {
    const range = (days: number) => ({ days, why: "it runs on its own rhythm" });
    const ranged: Surfaces = {
      commands: [
        { verb: "storytree adr pull", consumers: agent },
        { verb: "storytree adr list", consumers: agent, range: range(7) },
        { verb: "storytree adr show", consumers: agent, range: range(28) },
        { verb: "storytree quality graduate", consumers: agent, range: range(60) },
        { verb: "storytree quality ledger", consumers: agent, range: range(60) },
        { verb: "storytree quality risk", consumers: agent, range: range(180) },
        { verb: "storytree feedback show", consumers: agent, baseSet: "the owner's word keeps it", range: range(90) },
      ],
      tools: [{ verb: "quality_brief", consumers: agent, range: range(365) }],
      twins: [],
    };
    await world.log.append(world.project, { session: "drain-0", source: "tool", kind: "door-checked", since: world.now.toISOString(), until: world.now.toISOString(), filed: [] }, { at: world.now.toISOString() });
    const read: string[] = [];
    const log: LearnerWorld["log"] = {
      ...world.log,
      append: (project, line, options) => world.log.append(project, line, options),
      doorTally: (project, since) => {
        read.push(since);
        return world.log.doorTally(project, since);
      },
      lines: (project, filter) => {
        if (filter.kinds.includes("door-answered")) throw new Error("the learner read every door-answered line");
        return world.log.lines(project, filter);
      },
    };
    const said = await learnInDrain({ ...world, log, surfaces: ranged });
    const back = (days: number) => new Date(world.now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
    assert.deepEqual([...read].sort(), [back(180), back(60), back(28), back(7)]);
    const uncovered = said.filter((line) => line.includes("storytree quality graduate"));
    assert.equal(uncovered.length, 1, said.join("\n"));
    for (const named of [/storytree quality ledger/, /storytree quality risk/, /quality_brief/, /\b60\b/, /\b180\b/, /\b365\b/]) assert.match(uncovered[0]!, named);
    assert.doesNotMatch(uncovered[0]!, /storytree adr|storytree feedback/, "covered ranges and verbs that are not judged are not named");
  });
});

test("14.11 · a cut's review gives a verb with a range of its own that range and its sessions beside its name, and tells the session to read the doors over each range its verbs were judged over", async () => {
  await inProject([], async (world, library) => {
    const ranged: Surfaces = {
      ...surfaces,
      commands: [
        { verb: "storytree adr pull", consumers: agent },
        { verb: "storytree quality graduate", consumers: agent, range: { days: 7, why: "every landing runs it" } },
        { verb: "storytree session archive", consumers: agent, range: { days: 7, why: "every close runs it" } },
        { verb: "storytree session name", consumers: agent },
      ],
    };
    await mountedLongAgo(world, "storytree session archive", "storytree session name");
    const common = { harness: "claude-code", source: "tool" as const, kind: "door-answered" as const, door: "command" as const, outcome: "answered" as const, next: [] as string[] };
    const ago = (days: number) => new Date(world.now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
    await world.log.append(world.project, { ...common, session: "s0", verb: "storytree quality graduate" }, { at: ago(10) });
    for (let index = 0; index < 100; index += 1) {
      await world.log.append(world.project, { ...common, session: `recent-${index}`, verb: "storytree adr pull" }, { at: ago(6.9 - index * 0.06) });
    }
    const said = await learnInDrain({ ...world, surfaces: ranged });
    const queued = await queuedOn(world, library);
    const of = (group: string) => queued.find((increment) => increment.fields.title === reviewTitle(group))?.fields.body ?? "";
    const own = of("storytree quality");
    assert.match(own, /storytree quality graduate`? \(no call in 7 days across 124 sessions\)/, `${own}\n${said.join("\n")}`);
    const month = of("the tools with no command");
    assert.match(month, /quality_brief/);
    assert.doesNotMatch(month, /quality_brief`? \(no call in/, "a verb judged over 28 days is named alone");
    const week = /storytree doors --days 7\b/;
    const fourWeeks = /storytree doors --days 28\b/;
    const judgedAlone = /28 days across 200 sessions/;
    for (const expected of [fourWeeks, judgedAlone]) assert.match(month, expected, "only 28-day verbs");
    assert.doesNotMatch(month, week, "only 28-day verbs");
    assert.match(own, week, "only ranged verbs");
    for (const absent of [fourWeeks, /28 days across \d+ sessions/]) assert.doesNotMatch(own, absent, "only ranged verbs");
    for (const expected of [week, fourWeeks, judgedAlone]) assert.match(of("storytree session"), expected, "both ranges");
    assert.ok(!said.includes(NONE_OVER_28_DAYS), said.join("\n"));
  });
});

test("14.11 · a drain whose log is too young for 28 days judges a verb over its own covered range and says no verb was judged over 28 days", async () => {
  for (const [sessions, raised] of [[100, [reviewTitle("storytree quality")]], [99, []]] as const) {
    await inProject([], async (world, library) => {
      const ranged: Surfaces = {
        ...surfaces,
        commands: [{ verb: "storytree adr pull", consumers: agent }, { verb: "storytree quality graduate", consumers: agent, range: { days: 7, why: "every landing runs it" } }],
      };
      const common = { harness: "claude-code", source: "tool" as const, kind: "door-answered" as const, door: "command" as const, verb: "storytree adr pull", outcome: "answered" as const, next: [] as string[] };
      const ago = (days: number) => new Date(world.now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
      await world.log.append(world.project, { ...common, session: "recent-0" }, { at: ago(10) });
      for (let index = 0; index < sessions; index += 1) {
        await world.log.append(world.project, { ...common, session: `recent-${index}` }, { at: ago(6.9 - index * 0.06) });
      }
      const said = await learnInDrain({ ...world, surfaces: ranged });
      assert.deepEqual(titlesOf(await queuedOn(world, library)), raised, said.join("\n"));
      const nothingJudged = "  No cut candidates judged: disuse needs 28 days of lines and 100 sessions.";
      assert.deepEqual(
        said.filter((line) => line === NONE_OVER_28_DAYS || line === nothingJudged),
        [sessions === 100 ? NONE_OVER_28_DAYS : nothingJudged],
        said.join("\n"),
      );
    }, 0);
  }
});

test("14.21 · a want's friction quotes up to three distinct shell lines its refused word was run in, from the refusing sessions, beside its counts and hints followed", async () => {
  await inProject(["plan"], async (world, library) => {
    const quoted = [
      "PGPASSWORD=$(pnpm -s storytree auth get postgres) psql -h 127.0.0.1 -c \"$(pnpm -s storytree plan)\"",
      "pnpm storytree plan --arc arc_1 | head",
      "cd ~/code/storytree03 && pnpm -s storytree plan show",
      "pnpm exec storytree plan list --open",
    ];
    const runs: [string, string][] = [
      ["s0", quoted[0]!], ["s1", quoted[0]!], ["s2", quoted[0]!], ["s3", quoted[1]!], ["s4", quoted[2]!], ["s5", quoted[3]!],
      ["s6", "pnpm storytree arc list"],
      ["s50", "pnpm storytree plan --from-a-session-that-never-refused"],
    ];
    for (const [index, [session, command]] of runs.entries()) {
      const offset = 27.5 - Number(session.slice(1)) * 0.27 + 0.001;
      await world.log.append(world.project, { session, harness: "claude-code", source: "hook", kind: "command-started", command, call: `call-${index}` }, { at: new Date(world.now.getTime() - offset * 24 * 60 * 60 * 1000).toISOString() });
    }

    const said = await learnInDrain(world);
    const [want] = (await library.list("friction")).filter((friction) => friction.fields.title === 'Agents type "storytree plan", which no command answers');
    const evidence = want?.fields.evidence ?? "";
    assert.ok(evidence.includes('"storytree plan" refused as unknown 12 times in 12 sessions; no hint was followed.'), `${evidence}\n${said.join("\n")}`);
    const occurrences = (line: string) => evidence.split(line).length - 1;
    assert.deepEqual(quoted.map((line) => Math.min(occurrences(line), 2)).sort(), [0, 1, 1, 1], `exactly three of the four distinct lines, each once:\n${evidence}`);
    assert.equal(occurrences("pnpm storytree arc list"), 0, "a refusing session's line without the refused words is not quoted");
    assert.equal(occurrences("--from-a-session-that-never-refused"), 0, "a line from a session that never refused is not quoted");
  });
});
