import assert from "node:assert/strict";
import { test } from "node:test";

import { verb, type VerbFamilies, type VerbPlace } from "@storytree/library/verbs";

import { twinsOf } from "../door/commands/drain.js";
import type { DoorLine } from "./reading.js";
import { learnDoors as learnFrom, TOOLS_ALONE, type Surfaces } from "./learn.js";

const SINCE = "2026-10-01T00:00:00.000Z";

function learnDoors(lines: readonly DoorLine[], ...rest: Parameters<typeof learnFrom> extends [unknown, ...infer R] ? R : never): ReturnType<typeof learnFrom> {
  const calls = new Map<string, number>();
  for (const { verb } of lines) calls.set(verb, (calls.get(verb) ?? 0) + 1);
  return learnFrom({ sessions: new Set(lines.map(({ session }) => session)).size, ...(lines[0] === undefined ? {} : { first: lines[0].at }), calls, lines }, ...rest);
}
let at = 0;
function line(session: string, verb: string, more: Partial<DoorLine> = {}): DoorLine {
  at += 1;
  return { session, at: new Date(Date.parse(SINCE) + at * 1000).toISOString(), door: "command", verb, outcome: "answered", next: [], ...more };
}
const agent = ["agent"] as const;
const surfaces: Surfaces = {
  commands: [
    { verb: "storytree adr pull", consumers: agent },
    { verb: "storytree adr list", consumers: agent },
    { verb: "storytree quality graduate", consumers: agent },
    { verb: "storytree quality ledger", consumers: agent },
    { verb: "storytree quality brief", consumers: agent },
    { verb: "storytree processes stop", consumers: agent },
    { verb: "storytree setup uninstall", consumers: ["agent", "user"] },
    { verb: "storytree workspace let-go", consumers: ["watcher"] },
    { verb: "storytree workspace red", consumers: ["agent", "watcher"] },
  ],
  tools: [
    { verb: "quality_brief", consumers: agent },
    { verb: "stop_own_run", consumers: agent },
    { verb: "check_setup", consumers: agent },
    { verb: "focus", consumers: agent },
  ],
  twins: [{ command: "storytree quality brief", tool: "quality_brief" }, { command: "storytree processes stop", tool: "stop_own_run" }],
};
const OLD = new Map([...surfaces.commands, ...surfaces.tools].map(({ verb: name }) => [name, "2026-09-30T00:00:00.000Z"] as const));

function refusals(where: string, word: string, count: number, next?: (index: number) => DoorLine | undefined): DoorLine[] {
  return Array.from({ length: count }, (_, index) => {
    const session = `${word}-${index}`;
    const after = next?.(index);
    return [line(session, where, { outcome: "unknown", word, next: ["storytree adr pull", "storytree adr list"] }), ...(after === undefined ? [] : [{ ...after, session }])];
  }).flat();
}

test("14.10 · a word refused at least 10 times in one place whose follows stay below the pointer bar is a want; a tool's name, stray text, a rarer word and one above the bar are not", () => {
  const lesson = learnDoors([
    ...refusals("storytree friction", "list", 10, (index) => (index < 3 ? line("", "storytree adr pull") : undefined)),
    ...refusals("storytree adr", "show", 12, (index) => (index < 8 ? line("", "storytree adr pull") : undefined)),
    ...refusals("storytree", "plan", 11, (index) => (index < 10 ? line("", index % 2 === 0 ? "storytree adr pull" : "storytree adr list") : undefined)),
    ...refusals("storytree", "board", 10, () => line("", "storytree adr pull", { outcome: "refused" })),
    ...refusals("storytree", "contract", 9),
    ...refusals("storytree", "focus", 15),
    ...refusals("storytree", "he said \"a b\"", 12),
  ], surfaces, SINCE);
  assert.deepEqual(lesson.wants.map(({ where, word, refusals: count, sessions }) => [where, word, count, sessions]), [
    ["storytree", "plan", 11, 11],
    ["storytree", "board", 10, 10],
    ["storytree friction", "list", 10, 10],
  ]);
  assert.deepEqual(lesson.wants.find(({ word }) => word === "plan")?.followed, [{ target: "storytree adr list", count: 5 }, { target: "storytree adr pull", count: 5 }]);
  assert.deepEqual(lesson.wants.find(({ word }) => word === "board")?.followed, []);
});

test("14.11 · an agent-only verb, never one the watcher runs, with no call across 100 sessions in a covered window is a cut candidate by family; a twin unused in one door only is a gap, and a short or thin window cuts nothing", () => {
  const busy = Array.from({ length: 100 }, (_, index) => line(`s${index}`, index % 2 === 0 ? "storytree adr pull" : "storytree adr list"));
  const lines = [...busy, line("t", "storytree processes stop"), line("t", "storytree processes stop"), line("u", "focus", { door: "tool" })];
  const lesson = learnDoors(lines, surfaces, SINCE, [], OLD);
  assert.deepEqual(lesson.cuts, [
    { group: "storytree quality", verbs: [{ command: "storytree quality brief", tool: "quality_brief" }, { command: "storytree quality graduate" }, { command: "storytree quality ledger" }] },
    { group: TOOLS_ALONE, verbs: [{ tool: "check_setup" }] },
  ], "a verb a person or the watcher may call is never a candidate, and a verb called once is not one");
  assert.deepEqual(lesson.gaps, [{ unused: "stop_own_run", carriedBy: "storytree processes stop", calls: 2 }]);

  const late = lines.map((one) => ({ ...one, at: new Date(Date.parse(one.at) + 2 * 24 * 60 * 60 * 1000).toISOString() }));
  assert.equal(learnDoors(late, surfaces, SINCE, [], OLD).cuts, undefined, "lines that begin after the window's first day cannot judge disuse");
  assert.equal(learnDoors(lines.slice(3), surfaces, SINCE, [], OLD).cuts, undefined, "99 sessions are too few");
});

test("14.7 · base-set commands, tools and twinned pairs are never cut candidates: storytree feedback show with consumers ['agent'] and no calls stays", () => {
  const baseSet = "process_49535f785dc6 · Routing feedback notes, step 2";
  const kept: Surfaces = {
    commands: [
      { verb: "storytree feedback show", consumers: agent, baseSet },
      { verb: "storytree quality risk", consumers: agent, baseSet: "the accepted quality-risk decision keeps it" },
      { verb: "storytree adr list", consumers: agent },
    ],
    tools: [
      { verb: "story_risks", consumers: agent, baseSet: "the accepted quality-risk decision keeps it" },
      { verb: "kept_tool", consumers: agent, baseSet: "the owner's word keeps it" },
      { verb: "check_setup", consumers: agent },
    ],
    twins: [{ command: "storytree quality risk", tool: "story_risks" }],
  };
  const mounted = new Map([...kept.commands, ...kept.tools].map(({ verb: name }) => [name, "2026-09-30T00:00:00.000Z"] as const));
  const lesson = learnDoors(Array.from({ length: 100 }, (_, index) => line(`s${index}`, "storytree adr pull")), kept, SINCE, [], mounted);
  assert.deepEqual(lesson.cuts, [
    { group: "storytree adr", verbs: [{ command: "storytree adr list" }] },
    { group: TOOLS_ALONE, verbs: [{ tool: "check_setup" }] },
  ]);
  assert.deepEqual(lesson.gaps, []);
});

test("14.14 · a guessed word whose follows clear the bar is pointed to its leading target, once; a pointer its pointed calls mostly leave falls back, and only follows after a fallback count again", () => {
  const show = refusals("storytree adr", "show", 12, (index) => (index < 8 ? line("", "storytree adr pull") : index === 8 ? line("", "storytree adr list") : undefined));
  const focus = refusals("storytree", "focus", 12, () => line("", "storytree map"));
  const fresh = learnDoors([...show, ...focus], surfaces, SINCE);
  assert.deepEqual(fresh.pointers.map(({ where, word, to, others, follows, sessions }) => ({ where, word, to, others, follows, sessions })), [
    { where: "storytree adr", word: "show", to: "storytree adr pull", others: ["storytree adr list"], follows: 8, sessions: 8 },
  ]);
  assert.match(fresh.pointers[0]!.evidence, /refused as unknown 12 times in 12 sessions; hints followed: storytree adr pull 8, storytree adr list 1/);
  assert.deepEqual(fresh.fallbacks, []);

  const pointer = { where: "storytree adr", word: "show", to: "storytree adr pull", others: ["storytree adr list"], at: line("x", "storytree adr list").at };
  assert.deepEqual(learnDoors(show, surfaces, SINCE, [pointer]).pointers, [], "a word already pointed is not pointed again");

  const pointed = (index: number, outcome: DoorLine["outcome"], next?: string) => [
    line(`p${index}`, "storytree adr pull", { outcome, word: "show", pointedFrom: "storytree adr" }),
    ...(next === undefined ? [] : [line(`p${index}`, next)]),
  ];
  const left = [...pointed(0, "answered", "storytree adr list"), ...pointed(1, "answered", "storytree adr list"), ...pointed(2, "refused"),
    ...pointed(3, "answered", "storytree adr list"), ...pointed(4, "answered", "storytree arc show"), ...pointed(5, "answered")];
  assert.deepEqual(learnDoors([...show, ...left], surfaces, SINCE, [pointer]).fallbacks.map(({ where, word, to, calls, left: away }) => ({ where, word, to, calls, left: away })), [
    { where: "storytree adr", word: "show", to: "storytree adr pull", calls: 6, left: 4 },
  ]);
  assert.deepEqual(learnDoors([...show, ...left.slice(0, 6)], surfaces, SINCE, [pointer]).fallbacks, [], "four pointed calls are too few to judge");
  const stayed = [0, 1, 2, 3, 4, 5].flatMap((index) => pointed(index, "answered", index === 0 ? "storytree adr list" : "storytree arc show"));
  assert.deepEqual(learnDoors([...show, ...stayed], surfaces, SINCE, [pointer]).fallbacks, [], "pointed calls that mostly stay keep the pointer");

  const fallen = { where: "storytree adr", word: "show", others: [], at: line("x", "storytree adr list").at };
  assert.deepEqual(learnDoors(show, surfaces, SINCE, [fallen]).pointers, [], "follows before a fallback do not point the word again");
  const again = refusals("storytree adr", "show", 5, () => line("", "storytree adr list"));
  assert.deepEqual(learnDoors([...show, ...again], surfaces, SINCE, [fallen]).pointers.map(({ to, follows }) => ({ to, follows })), [{ to: "storytree adr list", follows: 5 }]);
});

const busy = () => Array.from({ length: 100 }, (_, index) => line(`s${index}`, "storytree adr pull"));

test("14.17 · a verb is judged for disuse only once it has been mounted for the whole window: one first seen inside it, or never seen, is no candidate, and a pair is as old as its older door", () => {
  const young = "2026-10-27T16:33:00.000Z";
  const mounted = new Map([...OLD, ["storytree quality graduate", young], ["storytree quality brief", young], ["check_setup", young]]);
  for (const unseen of ["storytree quality ledger", "storytree adr list", "storytree processes stop", "stop_own_run", "focus"]) mounted.delete(unseen);
  assert.deepEqual(learnDoors(busy(), surfaces, SINCE, [], mounted).cuts, [
    { group: "storytree quality", verbs: [{ command: "storytree quality brief", tool: "quality_brief" }] },
  ], "graduate and check_setup are a day old, the ledger was never seen, and the brief's tool is as old as the window");
  assert.deepEqual(learnDoors(busy(), surfaces, SINCE, [], mounted).unused, learnDoors(busy(), surfaces, SINCE, [], mounted).cuts, "the weekly check's unused verbs are judged the same way");
  assert.deepEqual(learnDoors(busy(), surfaces, SINCE).cuts, [], "with no verb seen mounted, nothing is a candidate");
});

test("14.18 · a command whose absent tool names the tool a plugin serves its job under is paired with it: unused while that tool carries it is a door gap, never a candidate, and both unused is one candidate", () => {
  const act = async () => ({ text: "" });
  const declared: VerbFamilies<VerbPlace>[] = [{ name: "quality", summary: "quality", verbs: [
    verb({ consumers: ["agent"], command: { family: "quality", name: "ledger", summary: "ledger" }, tool: { absent: "the plugin's tool part serves it", twin: "quality_ledger" }, inputs: {}, act }),
    verb({ consumers: ["agent"], command: { family: "quality", name: "graduate", summary: "graduate" }, tool: { absent: "the plugin's tool part serves it", twin: "graduate_check" }, inputs: {}, act }),
  ] }];
  const twins = twinsOf(declared);
  assert.deepEqual(twins, [{ command: "storytree quality ledger", tool: "quality_ledger" }, { command: "storytree quality graduate", tool: "graduate_check" }]);
  const paired: Surfaces = {
    commands: [{ verb: "storytree quality ledger", consumers: agent }, { verb: "storytree quality graduate", consumers: agent }],
    tools: [{ verb: "quality_ledger", consumers: agent }, { verb: "graduate_check", consumers: agent }],
    twins,
  };
  const mounted = new Map([...paired.commands, ...paired.tools].map(({ verb: name }) => [name, "2026-09-01T00:00:00.000Z"] as const));
  const lesson = learnDoors([...busy(), line("q", "storytree quality ledger"), line("q", "storytree quality ledger")], paired, SINCE, [], mounted);
  assert.deepEqual(lesson.gaps, [{ unused: "quality_ledger", carriedBy: "storytree quality ledger", calls: 2 }]);
  assert.deepEqual(lesson.cuts, [{ group: "storytree quality", verbs: [{ command: "storytree quality graduate", tool: "graduate_check" }] }]);

  const off = learnDoors(busy(), { ...paired, tools: [] }, SINCE, [], mounted);
  assert.deepEqual(off.gaps, [], "a twin whose tool is not served here leaves its command judged alone");
  assert.deepEqual(off.cuts, [{ group: "storytree quality", verbs: [{ command: "storytree quality ledger" }, { command: "storytree quality graduate" }] }]);
});
