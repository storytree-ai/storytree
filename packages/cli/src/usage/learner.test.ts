import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { connect, useStoryKinds, type Library } from "@storytree/library";
import { recordFriction } from "@storytree/friction";
import { frictionParts } from "@storytree/friction/closing";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { openActivityLog, type ActivityLog } from "@storytree/session-management";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";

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
      const wants = await library.createArc({ title: "Doors", intent: "Measure the doors", endState: "Measured" });
      const cuts = await library.createArc({ title: "Prune the front doors", intent: "Prune", endState: "Pruned" });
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

const CUT_TITLES = ["Cut, keep or merge the unused verbs in storytree quality?", "Cut, keep or merge the unused verbs in the tools with no command?"];

test("14.12 · the drain files a want as friction and raises a cut group as a question with an increment held on it, a second drain duplicates neither, and a project without the arcs learns nothing", async () => {
  await inProject(["plan"], async (world, library) => {
    assert.deepEqual(await learnInDrain({ ...world, arcs: { wants: "arc_000000000000", cuts: world.arcs.cuts } }), [], "a project without the arcs learns nothing");
    assert.equal((await library.list("friction")).length, 0);

    const first = await learnInDrain(world);
    const filed = (await library.list("friction")).filter((friction) => friction.fields.title === 'Agents type "storytree plan", which no command answers');
    assert.equal(filed.length, 1, first.join("\n"));
    assert.match(filed[0]?.fields.statement ?? "", new RegExp(world.arcs.wants), "it names the arc that measures the doors");
    const asked = await library.questions(world.arcs.cuts);
    assert.deepEqual(asked.map((question) => question.fields.title).sort(), CUT_TITLES);
    const held = (await library.list("increment")).filter((increment) => increment.fields.arc === world.arcs.cuts);
    assert.deepEqual(held.map((increment) => increment.fields.heldOn).sort(), asked.map((question) => [question.id]).sort(), "each group's increment is held on its question");

    await learnInDrain(world);
    assert.equal((await library.list("friction")).length, 1, "a second drain files no second want");
    assert.equal((await library.questions(world.arcs.cuts)).length, 2, "a second drain raises no second question");
    assert.equal((await library.list("increment")).length, 2, "a second drain parks no second increment");
  });
});

test("14.12 · the drain parks a cut group's increment carrying a queue-time capability prediction, a non-blank none-needed reason or a capabilities list, which storytree's own project refuses an open increment without", async () => {
  await inProject(["plan"], async (world, library) => {
    const parks: Parameters<Library["addIncrement"]>[0][] = [];
    const watching: Library = { ...library, addIncrement: (increment, options) => (parks.push(increment), library.addIncrement(increment, options)) };
    await learnInDrain({ ...world, library: watching });
    assert.equal(parks.length, 2, "each cut group's increment is parked");
    for (const parked of parks) {
      const { noneNeeded, capabilities } = parked;
      assert.ok((noneNeeded ?? "").trim() !== "" || (capabilities ?? []).length > 0, `${parked.title} names a prediction: ${JSON.stringify(parked)}`);
    }
  });
});

test("14.13 · a want is filed on the learner's own branch, so it never spends the landing session's three, and one past the learner's three waits while the rest of the step runs", async () => {
  await inProject(["plan", "story", "wait", "contract"], async (world, library) => {
    const said = await learnInDrain(world);
    const filed = await library.list("friction");
    assert.deepEqual(filed.map((friction) => friction.fields.provenance?.branch), ["(doors learner)", "(doors learner)", "(doors learner)"], said.join("\n"));
    assert.ok(said.includes("  1 more want waits for a later drain: the learner has filed its three for today."), said.join("\n"));
    assert.equal((await library.questions(world.arcs.cuts)).length, 2, "the cut groups are raised all the same");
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

test("14.16 · a drain a week or more after the last doors check reads the trailing week and files at most three standing-out items, skipping what the learner filed or raised, and records the check; a drain within the week does nothing", async () => {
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

test("14.19 · the drain writes the verbs it sees mounted for the first time as a door-mounted line, once, and a verb first seen inside the window is not raised for a cut", async () => {
  await inProject([], async (world, library) => {
    const born = { verb: "storytree session archive", consumers: agent };
    const said = await learnInDrain({ ...world, surfaces: { ...world.surfaces, commands: [...world.surfaces.commands, born] } });
    const mounted = async () => (await world.log.lines(world.project, { kinds: ["door-mounted"] })).map((line) => (line.kind === "door-mounted" ? { verbs: line.verbs, at: new Date(line.at).toISOString() } : undefined));
    assert.deepEqual((await mounted()).slice(1), [{ verbs: ["storytree session archive"], at: world.now.toISOString() }], said.join("\n"));
    assert.deepEqual((await library.questions(world.arcs.cuts)).map((question) => question.fields.title).sort(), CUT_TITLES, "the verbs seen before the window are raised, the new one is not");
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
    assert.deepEqual((await library.questions(world.arcs.cuts)).map((question) => question.fields.title).sort(), CUT_TITLES, "the cut groups are judged from the tally's calls");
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

test("14.11 · a cut question gives a verb with a range of its own that range and its sessions beside its name", async () => {
  await inProject([], async (world, library) => {
    const ranged: Surfaces = {
      ...surfaces,
      commands: [{ verb: "storytree adr pull", consumers: agent }, { verb: "storytree quality graduate", consumers: agent, range: { days: 7, why: "every landing runs it" } }],
    };
    const common = { harness: "claude-code", source: "tool" as const, kind: "door-answered" as const, door: "command" as const, outcome: "answered" as const, next: [] as string[] };
    const ago = (days: number) => new Date(world.now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
    await world.log.append(world.project, { ...common, session: "s0", verb: "storytree quality graduate" }, { at: ago(10) });
    for (let index = 0; index < 100; index += 1) {
      await world.log.append(world.project, { ...common, session: `recent-${index}`, verb: "storytree adr pull" }, { at: ago(6.9 - index * 0.06) });
    }
    const said = await learnInDrain({ ...world, surfaces: ranged });
    const asked = await library.questions(world.arcs.cuts);
    const of = (title: string) => asked.find((question) => question.fields.title === title)?.fields.statement ?? "";
    const own = of("Cut, keep or merge the unused verbs in storytree quality?");
    assert.ok(own.includes("storytree quality graduate (no call in 7 days across 124 sessions)"), `${own}\n${said.join("\n")}`);
    const month = of("Cut, keep or merge the unused verbs in the tools with no command?");
    assert.match(month, /quality_brief/);
    assert.doesNotMatch(month, /no call in/, "a verb judged over 28 days is named alone");
    assert.ok(!said.includes(NONE_OVER_28_DAYS), said.join("\n"));
  });
});

test("14.11 · a drain whose log is too young for 28 days judges a verb over its own covered range and says no verb was judged over 28 days", async () => {
  for (const [sessions, raised] of [[100, ["Cut, keep or merge the unused verbs in storytree quality?"]], [99, []]] as const) {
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
      assert.deepEqual((await library.questions(world.arcs.cuts)).map((question) => question.fields.title), raised, said.join("\n"));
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
