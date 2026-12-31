import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { Library, Storytree } from "@storytree/library";
import type { DoorWords } from "@storytree/library/verbs";
import type { SessionVerbContext } from "@storytree/session-management/verbs";
import { workRecords } from "@storytree/work-records";

import "../testing/no-host-factory.js";
import { withLibrary } from "../testing/pg.js";
import { drivenStory, plan, planReturn, sliceReturn } from "../testing/review-fixtures.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import { briefText, drillChange, drivesPrompt, drivesText, LEDGER_DATABASE, openReviews, qualityTools, sliceChange, standingOf, type Brief, type BriefGuardrail, type Reviews } from "../index.js";

const LIVE = new Date("2027-01-04T09:00:00+11:00");
const ENDS = new Date("2027-01-11T00:00:00+11:00");
const JUST_BEFORE = new Date(ENDS.getTime() - 1);

const LINE = '"show me which box each session is on" Every row names its box.';
const OTHER_LINE = '"the box name should stay" A refresh keeps the name.';
const LIST = "the sessions list";
const TIP = "the map's session tooltip";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

interface Said {
  readonly line: string;
  readonly places: readonly string[];
}

type Listed = BriefGuardrail & { readonly words?: { readonly line: string; readonly place: string } };

function body(...said: readonly Said[]): string {
  if (said.length === 0) return "SECRET BREAKDOWN of how to build it";
  return [
    "SECRET BREAKDOWN of how to build it",
    "",
    "## His words to drive",
    "",
    ...said.flatMap(({ line, places }) => [`- ${line}`, ...places.map((place) => `  - ${place}`)]),
    "",
    "## Done",
    "",
    "The rows are drawn.",
  ].join("\n");
}

function change(more = "a"): string {
  return `diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts\n+export const ${more} = 1;\n`;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

function wordDrives(brief: { readonly guardrails?: readonly BriefGuardrail[] }): Listed[] {
  return ((brief.guardrails ?? []) as readonly Listed[]).filter(({ id }) => id.includes("#words-"));
}

function driveAt(brief: { readonly guardrails?: readonly BriefGuardrail[] }, place: string): string {
  const found = wordDrives(brief).find((drive) => drive.words?.place === place);
  assert.ok(found, `the brief lists a drive of his line for ${place}; it lists ${JSON.stringify(brief.guardrails ?? [])}`);
  return found.id;
}

function placesOf(brief: Brief): string[] {
  return wordDrives(brief).map((drive) => drive.words!.place).sort();
}

async function reviewPlan(library: Library, reviews: Reviews, increment: string): Promise<void> {
  const planned = sliceChange(increment, "plan");
  await reviews.take(library.name, planned, planReturn(await reviews.brief(library, planned, "")));
}

async function reviewCode(library: Library, reviews: Reviews, increment: string, diff = change()): Promise<Brief> {
  const coded = sliceChange(increment, "code");
  const brief = await reviews.brief(library, coded, diff);
  await reviews.take(library.name, coded, sliceReturn(brief));
  return brief;
}

function judged(guardrail: string, verdict: "passed" | "failed", minutes?: unknown) {
  return { guardrail, verdict, ...(verdict === "failed" ? { why: `${guardrail} shows no box` } : {}), pictures: [`${verdict}.png`], trace: "opened the panel", ...(minutes === undefined ? {} : { minutes }) };
}

function drove(library: Library, reviews: Reviews, increment: string, review: number, drives: readonly object[]) {
  return reviews.drove(library.name, increment, { review, drives } as never);
}

async function failedOn(library: Library, reviews: Reviews, increment: string) {
  return (await reviews.failed(library.name, sliceChange(increment, "code"))).map(({ guardrail, why }) => ({ guardrail, why })).sort((a, b) => a.guardrail.localeCompare(b.guardrail));
}

async function world(library: Library, storytree: Storytree, said: readonly Said[], now: () => Date = () => LIVE) {
  const made = await plan(library);
  await workRecords(library).editIncrement(made.increment, { body: body(...said) });
  const [panel] = await drivenStory(library, made.capability, ["Show the panel"]);
  const reviews = await openReviews(storytree, now);
  return { ...made, panel: panel!, reviews };
}

async function storedReadings(library: Library, storytree: Storytree, increment: string) {
  const { rows } = await (await storytree.ownDatabase(LEDGER_DATABASE)).query<{ reading: { verdicts: Record<string, unknown>[]; faults?: Record<string, unknown>[] } | null }>(
    "SELECT reading FROM quality_briefs WHERE project = $1 AND change = $2 ORDER BY iteration",
    [library.name, sliceChange(increment, "code")],
  );
  return rows.map(({ reading }) => reading);
}

type ToolCall = { readonly library: Library; readonly storytree: Storytree; readonly project: string };

function registered() {
  const acts: Record<string, (args: object, call: ToolCall) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
  const inputs: Record<string, { parse(args: object): object }> = {};
  qualityTools().registerTools!((name, _description, input, act) => { acts[name] = act as never; inputs[name] = input as never; });
  return (name: string) => {
    const act = acts[name];
    assert.ok(act, `the tool ${name} is registered`);
    return async (args: object, library: Library, storytree: Storytree) => act(inputs[name]!.parse(args), { library, storytree, project: library.name });
  };
}

function command(library: Library, storytree: Storytree) {
  const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
  const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
  return (name: string) => {
    const verb = verbs.get(name);
    assert.ok(verb, `quality ${name} is a command`);
    return (input: object) => verb.act(input as never, context, WORDS);
  };
}

function atTheClock(t: TestContext, now: Date): void {
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
}

test("15.91 · a plan brief is refused, naming each fault, when the section of his words holds a line with no quoted words, a line with no place and text that is neither, and a well-formed section with a wrapped line, ended by the next level 1 or 2 heading, is briefed", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree, () => LIVE);
    const planned = sliceChange(increment, "plan");

    await workRecords(library).editIncrement(increment, { body: ["## His words to drive", "", "- each row names its box", `  - ${LIST}`, '- "make it blue" The row is blue.', "", "Also the map, probably.", "", "## Done"].join("\n") });
    await assert.rejects(reviews.brief(library, planned, ""), (error: Error) => {
      assert.match(error.message, /each row names its box/, "names the line with no quoted words");
      assert.match(error.message, /make it blue/, "names the line with no place");
      assert.match(error.message, /Also the map, probably\./, "names the text that is neither a line nor a place");
      return true;
    });
    assert.equal(await reviews.awaiting(library.name, planned), undefined, "a refused plan brief records nothing");

    for (const heading of ["## Done", "# Done"]) {
      await workRecords(library).editIncrement(increment, { body: ["## His words to drive", "", '- "show me which box each session is on" Every row names its box,', "  and keeps naming it.", `  - ${LIST}`, "", heading, "", "Plain text past the section.", "- a bullet with no quoted words"].join("\n") });
      assert.equal((await reviews.brief(library, planned, "")).slice, "plan", `the section ends at ${heading}`);
    }
  });
});

test("15.92 · a code slice's and a whole change's brief list one drive for each place of each of his lines beside the guardrails, whatever files the diff touches, and the brief's text leaves the rest of the body out, a drill's listing none", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, []);
    const coded = sliceChange(increment, "code");
    assert.deepEqual((await reviews.brief(library, coded, change())).guardrails?.map(({ id }) => id), [panel], "an increment with no lines is briefed as before, with no plan review");

    await workRecords(library).editIncrement(increment, { body: body({ line: '"show me which box each session is on" Every row names its box,\n  and keeps naming it after a refresh.', places: [LIST, TIP] }) });
    await reviewPlan(library, reviews, increment);
    const brief = await reviews.brief(library, coded, change());

    const line = '"show me which box each session is on" Every row names its box, and keeps naming it after a refresh.';
    const listed = wordDrives(brief).sort((a, b) => a.words!.place.localeCompare(b.words!.place));
    assert.deepEqual(listed.map(({ on, words }) => ({ on: on.id, words })), [
      { on: increment, words: { line, place: TIP } },
      { on: increment, words: { line, place: LIST } },
    ]);
    for (const drive of listed) {
      assert.match(drive.id, new RegExp(`^${increment}#words-.+$`));
      assert.ok(drive.check.includes(line) && drive.check.includes(drive.words!.place), `the drive's check holds the line and its place: ${drive.check}`);
    }
    assert.equal(new Set(listed.map(({ id }) => id)).size, 2, "each place is its own drive");
    assert.deepEqual(brief.guardrails!.map(({ id }) => id).filter((id) => !id.includes("#words-")), [panel], "the guardrail is still listed");

    const text = briefText(brief);
    for (const part of [line, LIST, TIP, ...listed.map(({ id }) => id)]) assert.ok(text.includes(part), `the brief's text holds ${part}:\n${text}`);
    assert.doesNotMatch(text, /SECRET BREAKDOWN|The rows are drawn/);

    const ids = listed.map(({ id }) => id).sort();
    assert.deepEqual(wordDrives(await reviews.brief(library, increment, change())).map(({ id }) => id).sort(), ids, "the whole change's brief");
    const untouched = await reviews.brief(library, coded, "diff --git a/README.md b/README.md\n+His words.\n");
    assert.deepEqual(untouched.guardrails?.map(({ id }) => id).sort(), ids, "a diff touching no source of the capability lists his lines and not the story's guardrail");
    assert.deepEqual(wordDrives(await reviews.brief(library, sliceChange(drillChange(increment), "code"), change())), [], "a drill lists none");
  });
});

test("15.92 · a drive answer leaving out one place of his line is refused, and a mismatch at one place stands failed while the other does not", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST, TIP] }]);
    await reviewPlan(library, reviews, increment);
    const brief = await reviewCode(library, reviews, increment);
    const [list, tip] = [driveAt(brief, LIST), driveAt(brief, TIP)];

    await assert.rejects(drove(library, reviews, increment, 1, [judged(panel, "passed"), judged(list, "failed", 3)]), new RegExp(`drive ${tip} is in the brief and the drive agent does not answer it`));
    await drove(library, reviews, increment, 1, [judged(panel, "passed"), judged(list, "failed", 3), judged(tip, "passed", 2)]);
    assert.deepEqual(await failedOn(library, reviews, increment), [{ guardrail: list, why: `${list} shows no box` }]);
  });
});

test("15.92 · a code or whole brief is refused, saying to have the plan reviewed again, while his lines are not the ones the last taken plan review read or none has read them, a plan brief not yet taken not counting, and a test slice's brief is not refused", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }]);
    const coded = sliceChange(increment, "code");
    const unread = /plan[^]*review|review[^]*plan/i;

    await assert.rejects(reviews.brief(library, coded, change()), unread, "no plan review has read the lines");
    await assert.rejects(reviews.brief(library, increment, change()), unread, "the whole change's brief too");
    assert.equal((await reviews.brief(library, sliceChange(increment, "test"), "diff --git a/packages/library/src/a.test.ts b/packages/library/src/a.test.ts\n+x\n")).slice, "test");

    const planned = sliceChange(increment, "plan");
    const issued = await reviews.brief(library, planned, "");
    await assert.rejects(reviews.brief(library, coded, change()), unread, "a plan brief issued and not taken has read nothing");
    await reviews.take(library.name, planned, planReturn(issued));
    assert.deepEqual(placesOf(await reviews.brief(library, coded, change())), [LIST]);

    await workRecords(library).editIncrement(increment, { body: body({ line: '"show me the box" Every row names its box.', places: [LIST] }) });
    await assert.rejects(reviews.brief(library, coded, change()), unread, "a reworded line");
    await assert.rejects(reviews.brief(library, increment, change()), unread, "a reworded line, the whole change");
    await workRecords(library).editIncrement(increment, { body: body({ line: LINE, places: [LIST, TIP] }) });
    await assert.rejects(reviews.brief(library, coded, change()), unread, "a place added");
    await workRecords(library).editIncrement(increment, { body: body() });
    await assert.rejects(reviews.brief(library, coded, change()), unread, "the lines taken out");
  });
});

test("15.92 · lines put in the plan after a code review, and read by a plan review, are something new to review on an unchanged diff", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    const reviews = await openReviews(storytree, () => LIVE);
    const coded = sliceChange(increment, "code");
    await reviewCode(library, reviews, increment);
    await assert.rejects(reviews.brief(library, coded, change()), /nothing new to review/);

    await workRecords(library).editIncrement(increment, { body: body({ line: LINE, places: [LIST, TIP] }) });
    await reviewPlan(library, reviews, increment);

    assert.deepEqual(placesOf(await reviews.brief(library, coded, change())), [TIP, LIST]);
  });
});

test("15.92 · a line his later words reworded takes its failure with it: once a plan review has read the new lines the next code review is not refused at the bound and does not list it, and an unchanged line keeps its drive", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }, { line: OTHER_LINE, places: [TIP] }]);
    const coded = sliceChange(increment, "code");
    await reviewPlan(library, reviews, increment);
    let ids: string[] = [];
    for (const review of [1, 2, 3]) {
      const brief = await reviewCode(library, reviews, increment);
      ids = [driveAt(brief, LIST), driveAt(brief, TIP)];
      await drove(library, reviews, increment, review, [judged(panel, "passed"), judged(ids[0]!, "failed", 3), judged(ids[1]!, "passed", 2)]);
    }
    await assert.rejects(reviews.brief(library, coded, change()), /no further review runs/);

    await workRecords(library).editIncrement(increment, { body: body({ line: '"name the box by its nickname" Every row gives the nickname.', places: [LIST] }, { line: OTHER_LINE, places: [TIP] }) });
    await reviewPlan(library, reviews, increment);
    const brief = await reviewCode(library, reviews, increment);

    assert.equal(brief.iteration, 4);
    assert.notEqual(driveAt(brief, LIST), ids[0], "a reworded line never inherits another's verdict");
    assert.equal(driveAt(brief, TIP), ids[1], "an unchanged line keeps its drive");
    assert.equal(wordDrives(brief).length, 2);
    await drove(library, reviews, increment, 4, [judged(panel, "passed"), judged(driveAt(brief, LIST), "passed", 1), judged(ids[1]!, "passed", 1)]);
    assert.deepEqual(await failedOn(library, reviews, increment), []);
  });
});

test("15.93 · the drives brief gives each of his lines with its place, says a mismatch with his words fails and taste does not, names the read-only copy and the live library, and asks for minutes, saying none of that with no lines", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, reviews } = await world(library, storytree, []);
    const read = async () => drivesText(await drivesPrompt(library, await reviews.drives(library.name, increment)));
    await reviewCode(library, reviews, increment);
    assert.doesNotMatch(await read(), /minutes|read-only copy|live library|his words/i, "a brief with no lines of his is as before");

    await workRecords(library).editIncrement(increment, { body: body({ line: LINE, places: [LIST, TIP] }) });
    await reviewPlan(library, reviews, increment);
    const brief = await reviewCode(library, reviews, increment, change("b"));
    const text = await read();

    const starts = brief.guardrails!.map(({ id }) => text.indexOf(id));
    for (const place of [LIST, TIP]) {
      const from = text.indexOf(driveAt(brief, place));
      assert.ok(from >= 0, `the drives brief lists the drive for ${place}:\n${text}`);
      const entry = text.slice(from, Math.min(text.length, ...starts.filter((start) => start > from)));
      assert.ok(entry.includes(LINE) && entry.includes(place), `the drive's entry gives the line and its place:\n${entry}`);
    }
    const lines = text.split("\n");
    assert.ok(lines.some((one) => /his words|owner's words/i.test(one) && /mismatch/i.test(one) && /fail/i.test(one) && /taste/i.test(one)), `a mismatch with his words there fails the drive and taste does not:\n${text}`);
    assert.ok(lines.some((one) => /read-only copy/i.test(one) && /never[^.]*live library/i.test(one)), `real data is driven on a read-only copy, never writing to the live library:\n${text}`);
    assert.match(text, /"minutes":/, "the return it asks for gives the minutes");
  });
});

test("15.94 · `quality take --drives` refuses, recording nothing, an answer or a fault on his line that gives no minutes above zero, and records the minutes given, a guardrail's answer needing none", async (t) => {
  atTheClock(t, LIVE);
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST, TIP] }]);
    await reviewPlan(library, reviews, increment);
    const brief = await reviewCode(library, reviews, increment);
    const [list, tip] = [driveAt(brief, LIST), driveAt(brief, TIP)];
    const take = command(library, storytree)("take");
    const fault = (minutes: unknown) => ({ guardrail: tip, fault: "the build broke", ...(minutes === undefined ? {} : { minutes }) });
    const given = (answered: unknown, faulted: unknown) => ({ increment, drives: JSON.stringify({ review: 1, drives: [judged(panel, "passed"), judged(list, "passed", answered), fault(faulted)] }) });

    for (const minutes of [undefined, 0, -1, "5"]) {
      await assert.rejects(take(given(minutes, 2)), new RegExp(`${escaped(list)}[^\\n]*minutes`), `an answer giving ${JSON.stringify(minutes)}`);
      await assert.rejects(take(given(2, minutes)), new RegExp(`${escaped(tip)}[^\\n]*minutes`), `a fault giving ${JSON.stringify(minutes)}`);
    }
    assert.deepEqual(await storedReadings(library, storytree, increment), [null], "nothing is recorded");

    await take(given(4, 0.5));
    const [reading] = await storedReadings(library, storytree, increment);
    assert.deepEqual(reading!.verdicts.map(({ guardrail, minutes }) => [guardrail, minutes]), [[panel, undefined], [list, 4]]);
    assert.deepEqual(reading!.faults!.map(({ guardrail, minutes }) => [guardrail, minutes]), [[tip, 0.5]]);
  });
});

test("15.94 · the quality_take tool records the minutes its drives give on a verdict and on a fault of his lines", async (t) => {
  atTheClock(t, LIVE);
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST, TIP] }]);
    await reviewPlan(library, reviews, increment);
    const brief = await reviewCode(library, reviews, increment);
    const [list, tip] = [driveAt(brief, LIST), driveAt(brief, TIP)];

    await registered()("quality_take")({ increment, drives: { review: 1, drives: [judged(panel, "passed"), judged(list, "passed", 4), { guardrail: tip, fault: "the build broke", minutes: 7 }] } }, library, storytree);

    const [reading] = await storedReadings(library, storytree, increment);
    assert.equal(reading!.verdicts.find(({ guardrail }) => guardrail === list)!["minutes"], 4);
    assert.equal(reading!.faults!.find(({ guardrail }) => guardrail === tip)!["minutes"], 7);
  });
});

test("15.95 · from 11 January 2027 in Sydney no plan or code brief reads the section of his words, and one millisecond before it both do", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment } = await plan(library);
    let now = JUST_BEFORE;
    const reviews = await openReviews(storytree, () => now);
    const planned = sliceChange(increment, "plan");
    const coded = sliceChange(increment, "code");

    await workRecords(library).editIncrement(increment, { body: ["## His words to drive", "", "- each row names its box", `  - ${LIST}`].join("\n") });
    await assert.rejects(reviews.brief(library, planned, ""), /each row names its box/);
    now = ENDS;
    assert.equal((await reviews.brief(library, planned, "")).slice, "plan");

    await workRecords(library).editIncrement(increment, { body: body({ line: LINE, places: [LIST] }) });
    now = JUST_BEFORE;
    await assert.rejects(reviews.brief(library, coded, change()), /plan[^]*review|review[^]*plan/i);
    now = ENDS;
    assert.deepEqual(wordDrives(await reviews.brief(library, coded, change())), []);
  });
});

test("15.95 · from the trial's last day a drive a review already listed no longer waits for an answer, stands, counts at the bound or is briefed to a drive agent, while what was recorded stays", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST, TIP] }]);
    const ended = await openReviews(storytree, () => ENDS);
    const coded = sliceChange(increment, "code");
    await reviewPlan(library, reviews, increment);

    const first = await reviewCode(library, reviews, increment, change("one"));
    const [list, tip] = [driveAt(first, LIST), driveAt(first, TIP)];
    const waiting = async (from: Reviews) => (await from.inconclusive(library.name, coded)).map(({ guardrail }) => guardrail).sort();
    const briefed = async (from: Reviews) => (await from.drives(library.name, increment)).drives.map(({ id }) => id).sort();
    assert.deepEqual(await waiting(reviews), [panel, list, tip].sort());
    assert.deepEqual(await waiting(ended), [panel]);
    assert.deepEqual(await briefed(ended), [panel]);
    await drove(library, ended, increment, 1, [judged(panel, "passed")]);

    for (const [review, more] of [[2, "two"], [3, "three"]] as const) {
      await reviewCode(library, reviews, increment, change(more));
      await drove(library, reviews, increment, review, [judged(panel, "passed"), judged(list, "failed", 3), judged(tip, "passed", 2)]);
    }
    const failure = [{ guardrail: list, why: `${list} shows no box` }];
    assert.deepEqual(await failedOn(library, reviews, increment), failure);
    assert.deepEqual(await failedOn(library, ended, increment), []);
    assert.deepEqual((await standingOf(ended, library, increment)).failed, []);
    await assert.rejects(reviews.brief(library, coded, change("four")), /no further review runs/);

    const after = await ended.brief(library, coded, change("four"));
    assert.deepEqual(after.guardrails?.map(({ id }) => id), [panel]);
    assert.deepEqual(await failedOn(library, reviews, increment), failure, "what was recorded stays");
  });
});

test("15.96 · a failed line of his words is never answered on main: the answer is refused saying the change has not yet done what he asked, and nothing is recorded, while a failed guardrail is answered", async () => {
  await withLibrary(async (library, storytree) => {
    const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST] }]);
    await reviewPlan(library, reviews, increment);
    const list = driveAt(await reviewCode(library, reviews, increment), LIST);
    await drove(library, reviews, increment, 1, [judged(panel, "failed"), judged(list, "failed", 3)]);
    const replay = { pictures: ["main.png"], trace: "the same step on origin/main" };

    await assert.rejects(reviews.answerOnMain(library.name, increment, { guardrail: list, ...replay }), /not yet done what (he|Mick) asked/i);
    await reviews.answerOnMain(library.name, increment, { guardrail: panel, ...replay });

    await reviewCode(library, reviews, increment, change("b"));
    const next = (await reviews.drives(library.name, increment)).drives;
    assert.deepEqual(next.find(({ id }) => id === panel)!.main, replay);
    assert.equal(next.find(({ id }) => id === list)!.main, undefined);
  });
});

async function falseAlarmWorld(library: Library, storytree: Storytree) {
  const { increment, panel, reviews } = await world(library, storytree, [{ line: LINE, places: [LIST, TIP] }]);
  await reviewPlan(library, reviews, increment);
  const brief = await reviewCode(library, reviews, increment);
  const [list, tip] = [driveAt(brief, LIST), driveAt(brief, TIP)];
  await drove(library, reviews, increment, 1, [judged(panel, "failed"), judged(list, "failed", 3), judged(tip, "passed", 2)]);
  const marks = async () => Object.fromEntries((await storedReadings(library, storytree, increment))[0]!.verdicts.map(({ guardrail, verdict, falseAlarm }) => [guardrail as string, [verdict, falseAlarm]]));
  const standing = [{ guardrail: list, why: `${list} shows no box` }, { guardrail: panel, why: `${panel} shows no box` }].sort((a, b) => a.guardrail.localeCompare(b.guardrail));
  return { increment, reviews, panel, list, tip, marks, standing };
}

test("15.97 · the quality_false_alarm tool keeps the reason with the failed verdict on his line and clears nothing, and refuses a passed line, a failed guardrail or a blank reason, marking nothing", async (t) => {
  atTheClock(t, LIVE);
  await withLibrary(async (library, storytree) => {
    const tools = registered();
    const mark = tools("quality_false_alarm");
    const { increment, reviews, panel, list, tip, marks, standing } = await falseAlarmWorld(library, storytree);
    const unmarked = { [panel]: ["failed", undefined], [list]: ["failed", undefined], [tip]: ["passed", undefined] };

    for (const [guardrail, reason, saying] of [[tip, "it was fine", new RegExp(escaped(tip))], [panel, "it was fine", new RegExp(escaped(panel))], [list, "   ", /reason/i]] as const) {
      await assert.rejects(mark({ increment, guardrail, reason }, library, storytree), saying);
    }
    assert.deepEqual(await marks(), unmarked);

    await mark({ increment, guardrail: list, reason: "the box was named under the fold" }, library, storytree);
    assert.deepEqual(await marks(), { ...unmarked, [list]: ["failed", "the box was named under the fold"] });
    assert.deepEqual(await failedOn(library, reviews, increment), standing, "the mark clears nothing");
  });
});

test("15.97 · `quality false-alarm <increment> <drive> --reason` keeps the reason with the failed verdict and clears nothing, and refuses a failed guardrail or a blank reason", async (t) => {
  atTheClock(t, LIVE);
  await withLibrary(async (library, storytree) => {
    const mark = command(library, storytree)("false-alarm");
    const { increment, reviews, panel, list, tip, marks, standing } = await falseAlarmWorld(library, storytree);

    await assert.rejects(mark({ increment, drive: panel, reason: "it was fine" }), new RegExp(escaped(panel)));
    await assert.rejects(mark({ increment, drive: list, reason: "" }), /reason/i);
    await mark({ increment, drive: list, reason: "the box was named under the fold" });

    assert.deepEqual(await marks(), { [panel]: ["failed", undefined], [list]: ["failed", "the box was named under the fold"], [tip]: ["passed", undefined] });
    assert.deepEqual(await failedOn(library, reviews, increment), standing, "the mark clears nothing");
  });
});
