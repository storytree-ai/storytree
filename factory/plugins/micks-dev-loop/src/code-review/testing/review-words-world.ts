import assert from "node:assert/strict";
import type { TestContext } from "node:test";

import type { Library, Storytree } from "@storytree/library";
import type { DoorWords } from "@storytree/library/verbs";
import type { SessionVerbContext } from "@storytree/session-management/verbs";
import { workRecords } from "@storytree/work-records";

import { drivenStory, plan, planReturn, sliceReturn } from "./review-fixtures.js";
import { QUALITY_FAMILIES } from "../verbs.js";
import { LEDGER_DATABASE, openReviews, qualityTools, sliceChange, type Brief, type BriefGuardrail, type Reviews } from "../index.js";

export const LIVE = new Date("2027-01-04T09:00:00+11:00");
export const ENDS = new Date("2027-01-08T00:00:00+11:00");
export const JUST_BEFORE = new Date(ENDS.getTime() - 1);

export const LINE = '"show me which box each session is on" Every row names its box.';
export const OTHER_LINE = '"the box name should stay" A refresh keeps the name.';
export const LIST = "the sessions list";
export const TIP = "the map's session tooltip";

export const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

export interface Said {
  readonly line: string;
  readonly places: readonly string[];
}

export type Listed = BriefGuardrail & { readonly words?: { readonly line: string; readonly place: string } };

export function body(...said: readonly Said[]): string {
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

export function change(more = "a"): string {
  return `diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts\n+export const ${more} = 1;\n`;
}

export const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export function wordDrives(brief: { readonly guardrails?: readonly BriefGuardrail[] }): Listed[] {
  return ((brief.guardrails ?? []) as readonly Listed[]).filter(({ id }) => id.includes("#words-"));
}

export function driveAt(brief: { readonly guardrails?: readonly BriefGuardrail[] }, place: string): string {
  const found = wordDrives(brief).find((drive) => drive.words?.place === place);
  assert.ok(found, `the brief lists a drive of his line for ${place}; it lists ${JSON.stringify(brief.guardrails ?? [])}`);
  return found.id;
}

export function placesOf(brief: Brief): string[] {
  return wordDrives(brief).map((drive) => drive.words!.place).sort();
}

export async function reviewPlan(library: Library, reviews: Reviews, increment: string): Promise<void> {
  const planned = sliceChange(increment, "plan");
  await reviews.take(library.name, planned, planReturn(await reviews.brief(library, planned, "")));
}

export async function reviewCode(library: Library, reviews: Reviews, increment: string, diff = change()): Promise<Brief> {
  const coded = sliceChange(increment, "code");
  const brief = await reviews.brief(library, coded, diff);
  await reviews.take(library.name, coded, sliceReturn(brief));
  return brief;
}

export function judged(guardrail: string, verdict: "passed" | "failed", minutes?: unknown) {
  return { guardrail, verdict, ...(verdict === "failed" ? { why: `${guardrail} shows no box` } : {}), pictures: [`${verdict}.png`], trace: "opened the panel", ...(minutes === undefined ? {} : { minutes }) };
}

export function drove(library: Library, reviews: Reviews, increment: string, review: number, drives: readonly object[]) {
  return reviews.drove(library.name, increment, { review, drives } as never);
}

export async function failedOn(library: Library, reviews: Reviews, increment: string) {
  return (await reviews.failed(library.name, sliceChange(increment, "code"))).map(({ guardrail, why }) => ({ guardrail, why })).sort((a, b) => a.guardrail.localeCompare(b.guardrail));
}

export async function world(library: Library, storytree: Storytree, said: readonly Said[], now: () => Date = () => LIVE) {
  const made = await plan(library);
  await workRecords(library).editIncrement(made.increment, { body: body(...said) });
  const [panel] = await drivenStory(library, made.capability, ["Show the panel"]);
  const reviews = await openReviews(storytree, now);
  return { ...made, panel: panel!, reviews };
}

export async function storedReadings(library: Library, storytree: Storytree, increment: string) {
  const { rows } = await (await storytree.ownDatabase(LEDGER_DATABASE)).query<{ reading: { verdicts: Record<string, unknown>[]; faults?: Record<string, unknown>[] } | null }>(
    "SELECT reading FROM quality_briefs WHERE project = $1 AND change = $2 ORDER BY iteration",
    [library.name, sliceChange(increment, "code")],
  );
  return rows.map(({ reading }) => reading);
}

export type ToolCall = { readonly library: Library; readonly storytree: Storytree; readonly project: string };

export function registered() {
  const acts: Record<string, (args: object, call: ToolCall) => Promise<{ text: string; data?: Record<string, unknown> }>> = {};
  const inputs: Record<string, { parse(args: object): object }> = {};
  qualityTools().registerTools!((name, _description, input, act) => { acts[name] = act as never; inputs[name] = input as never; });
  return (name: string) => {
    const act = acts[name];
    assert.ok(act, `the tool ${name} is registered`);
    return async (args: object, library: Library, storytree: Storytree) => act(inputs[name]!.parse(args), { library, storytree, project: library.name });
  };
}

export function command(library: Library, storytree: Storytree) {
  const verbs = new Map(QUALITY_FAMILIES[0]!.verbs.map((one) => [(one.command as { name: string }).name, one]));
  const context = { folder: process.cwd(), library, project: library.name, session: "person:test", server: storytree } as unknown as SessionVerbContext;
  return (name: string) => {
    const verb = verbs.get(name);
    assert.ok(verb, `quality ${name} is a command`);
    return (input: object) => verb.act(input as never, context, WORDS);
  };
}

export function atTheClock(t: TestContext, now: Date): void {
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
}
