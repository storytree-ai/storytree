import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";
import type { Library, RecordType, SchemaRecord, WriteOptions } from "@storytree/library";
import { pullRepository, type PrCutover } from "@storytree/library/pr-cutover";

import type { GitHub } from "@storytree/ci-health";
import { investigateFlakyTest, placeOf } from "@storytree/ci-health/investigate";
import { workRecords } from "@storytree/work-records";

import { escapesOf } from "./kind.js";

export type ScopeRule = (files: readonly string[]) => { readonly full: boolean; readonly dirs: readonly string[] };

export const CODE_WORKFLOWS: ReadonlySet<string> = new Set(["CI"]);
export const PROPERTY_NIGHTLY = "Property checks nightly";
export const OWN_HEALTH = "Own health";
const INVESTIGATION = /^The flaky test "(.*)" passes reliably$/;
const RETRY_MARKER = /storytree test retry · ([^\n]+?) · [^\n]*? · retry \d+ of \d+ after \d+ ms · /g;
const testKey = (test: string) => test.replaceAll("\\", "/");
const ranAs = (run: number) => new RegExp(`(?<!\\d)${run}(?!\\d)`);
function answeredBy(increments: readonly { id: string; fields: { title: string; body?: string; remedies?: readonly string[] | undefined } }[], frictions: ReadonlyMap<string, string>, test: string, run: number): string | undefined {
  const number = /^(\d+)\.(\d+) · /.exec(test);
  const named = number === null ? undefined : new RegExp(`(?<![\\d.])${number[1]}\\.${number[2]}(?!\\.?\\d)`);
  const ran = ranAs(run);
  const textOf = ({ title, body, remedies }: { title: string; body?: string; remedies?: readonly string[] | undefined }) => [title, body ?? "", ...(remedies ?? []).map((id) => frictions.get(id) ?? "")].join("\n");
  return increments.find(({ fields }) => (fields.title.includes(test) || named?.test(fields.title) === true) && ran.test(textOf(fields)))?.id;
}
const BY = "storytree redblue ci";
const STAMP = /^\d{4}-\d\d-\d\dT[\d:.]+Z /;
const FAILED = /^\s*✖ (.*) \(\d+(?:\.\d+)?ms\)$/;
const FRAME = /^\s+at (?:async )?(.+?) \((.+):(\d+):\d+\)$/;
const BODY = "TestContext.<anonymous>";
const REPO_FILE = new RegExp(`(?:^|/)((?:${WORKSPACE_ROOTS.join("|")})/[^/]+)/.+$`);
const LOST_CONNECTION = /\b57P03\b|\b08006\b|terminating connection|server closed the connection unexpectedly|Connection terminated unexpectedly/;

type Frame = { readonly name: string; readonly file: string; readonly line: number };
export type Fixture = { readonly key: string; readonly unit: string };

function blocksOf(log: string, test: string): string[][] {
  const blocks: string[][] = [];
  let block: string[] | undefined;
  for (const raw of log.split("\n")) {
    const line = raw.replace(/\r$/, "").replace(STAMP, "");
    if (FAILED.test(line)) {
      block = FAILED.exec(line)![1] === test ? [] : undefined;
      if (block !== undefined) blocks.push(block);
    } else if (block !== undefined) {
      if (/^\s/.test(line)) block.push(line);
      else block = undefined;
    }
  }
  return blocks;
}

function stacksOf(log: string, test: string): Frame[][] {
  return blocksOf(log, test).map((block) => block.flatMap((line) => {
    const frame = FRAME.exec(line);
    return frame === null ? [] : [{ name: frame[1]!, file: frame[2]!, line: Number(frame[3]) }];
  }));
}

function lostConnection(jobs: readonly RunJob[], test: string): boolean {
  return jobs.some(({ log }) => blocksOf(log, test).some((block) => block.some((line) => LOST_CONNECTION.test(line))));
}

function fixtureOf(jobs: readonly RunJob[], test: string): Fixture | null | undefined {
  for (const { log } of jobs) {
    for (const frames of stacksOf(log, test)) {
      const at = frames.findIndex(({ name }) => name === BODY);
      if (at < 1) continue;
      const body = frames[at]!;
      const fixture = frames[at - 1]!;
      if (frames.slice(0, at - 1).some(({ file, line }) => file === body.file && line >= body.line)) return null;
      const path = fixture.file.replaceAll("\\", "/");
      const unit = REPO_FILE.exec(path)?.[1];
      if (unit === undefined) return undefined;
      if (unit === "packages/test-waits") return null;
      return { key: `${path.slice(path.indexOf(unit))} › ${fixture.name}`, unit };
    }
  }
  return undefined;
}

export interface FailedRun {
  readonly id: number;
  readonly attempt: number;
  readonly workflow: string;
  readonly event: string;
  readonly head: string;
  readonly branch: string;
  readonly conclusion: string;
  readonly createdAt: string;
  readonly pr?: number;
}

export interface RunJob {
  readonly name: string;
  readonly conclusion: string | null;
  readonly steps: number;
  readonly log: string;
}

export interface RunFacts {
  readonly jobs: readonly RunJob[];
  readonly pr?: number;
  readonly reach: ReadonlySet<string>;
  readonly passedSameHead: boolean;
  readonly queue?: "flake" | "real" | "ahead" | "unknown";
  readonly laterGreen?: { readonly head: string; readonly reaches: (unit: string) => boolean };
}

export interface WatcherReading {
  readonly FOLLOWERS: ReadonlySet<string>;
  readFailures(runs: readonly { id: number; attempt: number; repo: string; jobs: readonly RunJob[] }[], reach: ReadonlySet<string>): {
    outside: boolean; units: string[]; tests: string[]; where: Record<string, string>;
  };
  reachOf(files: readonly string[]): Set<string>;
  queueOutcome(red: { parents: readonly string[] }, at: { merged: boolean; head?: string; reached?: boolean }): "flake" | "real" | "ahead" | "unknown";
  onMain(status: string): boolean;
}

export type SortedTest = { readonly test: string; readonly unit?: string; readonly fixture?: Fixture | null; readonly lostConnection?: true } & (
  | { readonly verdict: "flake" | "real"; readonly why: string }
  | { readonly verdict: "undecided" }
);

export type RunSort =
  | { readonly kind: "infra"; readonly why: string }
  | { readonly kind: "own-health" }
  | { readonly kind: "no-test"; readonly units: readonly string[] }
  | { readonly kind: "tests"; readonly tests: readonly SortedTest[] };

export function sortByWorkflow(run: FailedRun): RunSort | undefined {
  if (run.workflow === OWN_HEALTH) return { kind: "own-health" };
  if (!CODE_WORKFLOWS.has(run.workflow) && run.workflow !== PROPERTY_NIGHTLY) return { kind: "infra", why: `${run.workflow} tests no code` };
  if (run.conclusion === "timed_out" || run.conclusion === "cancelled") return { kind: "infra", why: `the run ${run.conclusion === "timed_out" ? "timed out" : "was cancelled"}` };
  return undefined;
}

export function sortRun(run: FailedRun, facts: RunFacts, watcher: WatcherReading): RunSort {
  const byWorkflow = sortByWorkflow(run);
  if (byWorkflow !== undefined) return byWorkflow;
  const red = facts.jobs.filter((job) => !watcher.FOLLOWERS.has(job.name) && job.conclusion !== "success" && job.conclusion !== "skipped" && job.conclusion !== null);
  if (red.length > 0 && red.every((job) => job.conclusion === "timed_out" || job.conclusion === "cancelled")) {
    return { kind: "infra", why: "its red jobs only timed out or were cancelled" };
  }
  const failures = watcher.readFailures([{ id: run.id, attempt: run.attempt, repo: "", jobs: facts.jobs }], facts.reach);
  if (failures.tests.length === 0) return { kind: "no-test", units: failures.units };
  const tests = failures.tests.map((test): SortedTest => {
    const unit = failures.where[test];
    const fixture = fixtureOf(facts.jobs, test);
    const lost = lostConnection(facts.jobs, test) ? { lostConnection: true as const } : {};
    const placed = { ...(unit === undefined ? {} : { unit }), ...(fixture === undefined ? {} : { fixture }), ...lost };
    if (run.workflow === PROPERTY_NIGHTLY) return { test, ...placed, verdict: "real", why: "a property check found a counterexample on a fresh seed" };
    if (failures.outside) return { test, ...placed, verdict: "flake", why: "it failed outside what its pull request changes" };
    if (facts.passedSameHead) return { test, ...placed, verdict: "flake", why: `its head ${run.head.slice(0, 12)} passed on a rerun, unchanged` };
    if (facts.queue === "flake") return { test, ...placed, verdict: "flake", why: "the merge queue's red merged at the head it was red at" };
    const green = facts.laterGreen;
    if (green === undefined || green.head === run.head || unit === undefined) {
      return { test, ...placed, verdict: "undecided" };
    }
    return green.reaches(unit)
      ? { test, ...placed, verdict: "real", why: `it failed at ${run.head.slice(0, 12)} and passed only at ${green.head.slice(0, 12)}, once the pull request changed code ${unit} reaches` }
      : { test, ...placed, verdict: "flake", why: `it passed at ${green.head.slice(0, 12)} with no change reaching ${unit}` };
  });
  return { kind: "tests", tests };
}

export interface HarvestLedger {
  harvested(ids: readonly number[]): Promise<ReadonlySet<number>>;
  mark(rows: readonly { id: number; sorted: string }[]): Promise<void>;
}

export interface HarvestSource {
  readonly repository?: string;
  failedRuns(since: Date): Promise<readonly FailedRun[]>;
  successfulRuns?(since: Date): Promise<readonly FailedRun[]>;
  facts(run: FailedRun): Promise<RunFacts>;
  contains?(run: FailedRun, pr: number): Promise<boolean>;
}

export interface HarvestCounts {
  readonly runs: number;
  readonly already: number;
  readonly infra: number;
  readonly ownHealth: number;
  readonly noTest: number;
  readonly waiting: number;
  readonly unsettled: number;
  readonly flakes: number;
  readonly investigations: readonly string[];
  readonly real: number;
  readonly escaped: number;
  readonly unjudged: number;
  readonly generalise: number;
  readonly unread: number;
}

type FrontDoor = ReturnType<typeof workRecords<Library>>;

export type HarvestLibrary = Pick<Library, "projectTree" | "writeKnowledge" | "list" | "prCutover"> & Pick<FrontDoor, "investigateFlake" | "editIncrement">;

function capabilityOf(library: Awaited<ReturnType<Library["projectTree"]>>, contract: string | undefined): string | undefined {
  if (contract === undefined) return undefined;
  for (const story of library.stories) for (const capability of story.capabilities) if (capability.contracts.some(({ id }) => id === contract)) return capability.id;
  return undefined;
}

type Tally = Record<"runs" | "already" | "infra" | "ownHealth" | "noTest" | "waiting" | "unsettled" | "flakes" | "real" | "escaped" | "unread", number>;
type SortedRun = { run: FailedRun; pr: number | undefined; tests: readonly SortedTest[] };
type Decided = SortedTest & { readonly why: string };
type Marks = { id: number; sorted: string }[];
type Increments = Awaited<ReturnType<FrontDoor["listIncrements"]>>;
interface Routing {
  library: HarvestLibrary; write: WriteOptions; counts: Tally; recorded: Set<string>; written: SchemaRecord<"escape">[];
  investigations: Set<string>; treeOf: () => Promise<Awaited<ReturnType<Library["projectTree"]>>>; increments: Increments;
  frictions: ReadonlyMap<string, string>; source: HarvestSource; cutover: PrCutover | undefined;
}

function recordedKeys(patterns: readonly SchemaRecord<"escape">[]): Set<string> {
  return new Set(patterns.flatMap(({ fields }) => [
    ...(fields.instance.run === undefined || fields.instance.test === undefined ? [] : [`${fields.instance.run}\n${fields.instance.test}`]),
    ...(fields.instance.escape === undefined ? [] : [fields.instance.escape]),
  ]));
}

async function sortRuns(runs: readonly FailedRun[], done: ReadonlySet<number>, source: HarvestSource, watcher: WatcherReading, counts: Tally, marks: Marks): Promise<SortedRun[]> {
  const sortedRuns: SortedRun[] = [];
  for (const run of runs) {
    if (done.has(run.id)) { counts.already++; continue; }
    let sorted = sortByWorkflow(run);
    let pr = run.pr;
    if (sorted === undefined) {
      try {
        const facts = await source.facts(run);
        pr ??= facts.pr;
        sorted = sortRun(run, facts, watcher);
      } catch {
        counts.unread++;
        continue;
      }
    }
    if (sorted.kind === "infra") { counts.infra++; marks.push({ id: run.id, sorted: "infra" }); continue; }
    if (sorted.kind === "own-health") { counts.ownHealth++; marks.push({ id: run.id, sorted: "own-health" }); continue; }
    if (sorted.kind === "no-test") { counts.noTest++; marks.push({ id: run.id, sorted: "no-test" }); continue; }
    sortedRuns.push({ run, pr, tests: sorted.tests });
  }
  return sortedRuns;
}

type Flake = { readonly test: string; readonly why: string };

async function flakyTests(library: HarvestLibrary, increments: Increments, sortedRuns: readonly SortedRun[]): Promise<Map<string, Flake>> {
  const investigating = new Set(increments.filter(({ fields }) => fields.status !== "closed").map(({ fields }) => fields.arc));
  const flaky = new Map<string, Flake>();
  for (const arc of await workRecords(library).listArcs()) {
    const test = INVESTIGATION.exec(arc.fields.title)?.[1];
    if (test !== undefined && investigating.has(arc.id)) flaky.set(testKey(test), { test, why: `it is under investigation as a flaky test (${arc.id})` });
  }
  for (const { run, tests } of sortedRuns) for (const one of tests) if (one.verdict === "flake" && !flaky.has(testKey(one.test))) flaky.set(testKey(one.test), { test: one.test, why: `it flaked in run ${run.id} too` });
  return flaky;
}

type Earlier = { readonly id: string; readonly lacksFix: boolean };

async function earlierOf({ increments, frictions, source, cutover }: Routing, run: FailedRun, one: SortedTest): Promise<Earlier | undefined> {
  const { fixture } = one;
  const named = (fixture === undefined || fixture === null ? undefined : answeredBy(increments, frictions, fixture.key, run.id)) ?? answeredBy(increments, frictions, one.test, run.id);
  if (named !== undefined) return { id: named, lacksFix: false };
  const key = testKey(fixture?.key ?? one.test);
  const { repository } = source;
  if (repository === undefined) return undefined;
  for (const { id, fields: { outcome, fixesTest } } of increments) {
    if (outcome?.disposition !== "landed" || outcome.pr === undefined || testKey(fixesTest ?? "") !== key) continue;
    if (pullRepository(cutover, outcome.pr, outcome.date, repository) !== repository) continue;
    const pr = Number(outcome.pr.match(/\d+/g)!.at(-1));
    if (source.contains !== undefined && !(await source.contains(run, pr))) return { id, lacksFix: true };
  }
  return undefined;
}

async function routeFlake(routing: Routing, run: FailedRun, where: string, one: Decided, earlier: Earlier | undefined): Promise<void> {
  const { library, write, counts, investigations } = routing;
  const { fixture } = one;
  const unit = fixture?.unit ?? one.unit;
  const named = fixture === undefined ? "" : `"${one.test}" failed ${fixture === null ? "in its body" : `in ${fixture.key}'s setup`}; `;
  const victim = one.lostConnection === undefined ? "" : ` It lost its Postgres connection, so start from run ${run.id}'s test-postgres-log artifact, not from this test, which may be the victim of a neighbour that crashed the shared server. CI keeps that artifact for one day; once it is gone, read in the run's job log which tests ran just before.`;
  const evidence = `${where} (${run.event}): ${named}the harvest read it as a flake, since ${one.why}.${victim}`;
  if (earlier?.lacksFix === true) {
    await workRecords(library).editIncrement(earlier.id, ({ body }) => (ranAs(run.id).test(body) ? {} : { body: `${body}\n- ${evidence}` }), write);
  }
  const id = earlier?.id ?? await investigateFlakyTest(library as Library, {
    test: fixture?.key ?? one.test, ...(unit === undefined ? {} : { unit }), seen: `run ${run.id}`, by: BY, evidence,
    found: `The daily harvest of failed CI runs found it failing ${where}`,
  }, write);
  counts.flakes++;
  if (id !== undefined) investigations.add(id);
}

async function routeGreenRuns(routing: Routing, runs: readonly FailedRun[], done: ReadonlySet<number>, source: HarvestSource, marks: Marks, now: Date): Promise<void> {
  const { library, write, counts, investigations } = routing;
  const today = now.toISOString().slice(0, 10);
  const days = new Map<string, FailedRun[]>();
  for (const run of runs) {
    const day = new Date(run.createdAt).toISOString().slice(0, 10);
    if (done.has(run.id) || day === today) continue;
    days.set(day, [...days.get(day) ?? [], run]);
  }
  for (const day of [...days.keys()].sort()) {
    const dayRuns = days.get(day)!;
    const rescues = new Map<string, { count: number; runs: Set<number> }>();
    let readAll = true;
    for (const run of dayRuns) {
      let facts: RunFacts;
      try {
        facts = await source.facts(run);
      } catch {
        counts.unread++;
        readAll = false;
        break;
      }
      for (const { log } of facts.jobs) {
        for (const [, file] of log.matchAll(RETRY_MARKER)) {
          const seen = rescues.get(file!) ?? { count: 0, runs: new Set<number>() };
          seen.count++;
          seen.runs.add(run.id);
          rescues.set(file!, seen);
        }
      }
    }
    if (!readAll) continue;
    for (const [file, { count, runs: ids }] of [...rescues].sort(([a], [b]) => a.localeCompare(b))) {
      const unit = REPO_FILE.exec(file)?.[1];
      const text = `${day}: ${count} retry ${count === 1 ? "rescue" : "rescues"} in green runs (runs ${[...ids].sort((a, b) => a - b).join(", ")})`;
      const id = await investigateFlakyTest(library as Library, {
        test: file, ...(unit === undefined ? {} : { unit }), seen: text, evidence: text, by: BY,
        found: "The daily harvest of green CI runs found the shared retry marker rescuing it",
      }, write);
      counts.flakes++;
      if (id !== undefined) investigations.add(id);
    }
    for (const run of dayRuns) marks.push({ id: run.id, sorted: "green" });
  }
}

async function routeReal(routing: Routing, { run, pr }: SortedRun, where: string, one: Decided): Promise<void> {
  const { library, write, counts, recorded, written, treeOf } = routing;
  if (recorded.has(`${run.id}\n${one.test}`)) return;
  const place = placeOf(await treeOf(), one.unit === undefined ? {} : { unit: one.unit }, one.test);
  const capability = capabilityOf(await treeOf(), place.contract);
  written.push(await library.writeKnowledge("escape", {
    title: `Unjudged: "${one.test}" failed ${where}`,
    description: `A real failure CI caught on ${run.workflow} (${run.event}), waiting for the agent's judgement of its class and whether it generalises.`,
    instance: {
      run: run.id, ...(pr === undefined ? {} : { pr }), head: run.head, test: one.test,
      ...(place.contract === undefined ? {} : { contract: place.contract }), ...(place.story === undefined ? {} : { story: place.story }),
      ...(capability === undefined ? {} : { capability }),
    },
    caughtAt: "ci",
    reasoning: `Real, not a flake: ${one.why}.`,
  }, write));
  recorded.add(`${run.id}\n${one.test}`);
  counts.real++;
}

async function routeRuns(routing: Routing, sortedRuns: readonly SortedRun[], flaky: ReadonlyMap<string, Flake>, marks: Marks, now: Date, windowMs: number): Promise<void> {
  const { counts } = routing;
  for (const sortedRun of sortedRuns) {
    const { run, pr, tests: read } = sortedRun;
    const tests = read.map((one): SortedTest => {
      const earlier = flaky.get(testKey(one.test));
      if (run.workflow === PROPERTY_NIGHTLY || earlier === undefined) return one;
      if (one.verdict === "flake" && !earlier.why.startsWith("it is under investigation")) return { ...one, test: earlier.test };
      return { ...one, test: earlier.test, verdict: "flake", why: earlier.why };
    });
    const old = now.getTime() - Date.parse(run.createdAt) >= windowMs - 86_400_000;
    if (tests.some(({ verdict }) => verdict === "undecided") && !old) { counts.waiting++; continue; }
    const where = `run ${run.id}${pr === undefined ? "" : ` (PR #${pr})`} at ${run.head.slice(0, 12)}`;
    const earlier = await Promise.all(tests.map(async (one) => (one.verdict === "flake" ? earlierOf(routing, run, one) : undefined))).catch(() => undefined);
    if (earlier === undefined) { counts.unread++; continue; }
    for (const [at, one] of tests.entries()) {
      if (one.verdict === "undecided") continue;
      if (one.verdict === "flake") await routeFlake(routing, run, where, one, earlier[at]);
      else await routeReal(routing, sortedRun, where, one);
    }
    if (tests.some(({ verdict }) => verdict === "undecided")) counts.unsettled++;
    marks.push({ id: run.id, sorted: tests.some(({ verdict }) => verdict === "real") ? "real" : tests.every(({ verdict }) => verdict === "flake") ? "flake" : "unsettled" });
  }
}

async function writeEscaped({ library, write, counts, recorded, written, increments }: Routing): Promise<void> {
  for (const increment of increments) {
    const fields = increment.fields;
    const escape = fields.escape;
    if (fields.status !== "closed" || fields.outcome?.disposition !== "landed") continue;
    if (escape === undefined || escape === "none" || recorded.has(increment.id)) continue;
    const pr = /^#?(\d+)$/.exec(escape.causedBy)?.[1];
    written.push(await library.writeKnowledge("escape", {
      title: `Unjudged: the escape ${increment.id} fixed`,
      description: `A defect that reached main, caused by ${escape.causedBy}, fixed by "${increment.fields.title}"; waiting for the agent's judgement of its class and whether it generalises.`,
      instance: {
        ...(pr === undefined ? {} : { pr: Number(pr) }), ...(escape.commit === undefined ? {} : { head: escape.commit }),
        story: escape.story, escape: increment.id,
      },
      caughtAt: "escaped",
      reasoning: `Real: ${increment.id} landed fixing an escape caused by ${escape.causedBy}, which reached main past every layer.`,
    }, write));
    recorded.add(increment.id);
    counts.escaped++;
  }
}

export async function harvest({ library, source, ledger, watcher, now = new Date(), days = 7, write = {} }: {
  library: HarvestLibrary; source: HarvestSource; ledger: HarvestLedger; watcher: WatcherReading; now?: Date; days?: number; write?: WriteOptions;
}): Promise<HarvestCounts> {
  const windowMs = days * 86_400_000;
  const since = new Date(now.getTime() - windowMs);
  const runs = await source.failedRuns(since);
  const greenRuns = await source.successfulRuns?.(since) ?? [];
  const done = await ledger.harvested([...runs, ...greenRuns].map(({ id }) => id));
  const patterns = await escapesOf(library);
  let tree: Awaited<ReturnType<Library["projectTree"]>> | undefined;
  const treeOf = async () => (tree ??= await library.projectTree());
  const counts: Tally = { runs: runs.length, already: 0, infra: 0, ownHealth: 0, noTest: 0, waiting: 0, unsettled: 0, flakes: 0, real: 0, escaped: 0, unread: 0 };
  const marks: Marks = [];

  const sortedRuns = await sortRuns(runs, done, source, watcher, counts, marks);
  const increments = await workRecords(library).listIncrements();
  const flaky = await flakyTests(library, increments, sortedRuns);
  const remedied = increments.some(({ fields }) => (fields.remedies ?? []).length > 0);
  const frictions = new Map(remedied ? (await library.list("friction" as RecordType)).map(({ id, fields }) => [id, JSON.stringify(fields)]) : []);
  const routing: Routing = { library, write, counts, recorded: recordedKeys(patterns), written: [], investigations: new Set(), treeOf, increments, frictions, source, cutover: await library.prCutover() };
  await routeRuns(routing, sortedRuns, flaky, marks, now, windowMs);
  await routeGreenRuns(routing, greenRuns, done, source, marks, now);
  await writeEscaped(routing);

  const order = new Map([...runs, ...greenRuns].map(({ id }, at) => [id, at]));
  await ledger.mark(marks.sort((a, b) => order.get(a.id)! - order.get(b.id)!));
  const all = [...patterns, ...routing.written];
  return {
    ...counts,
    investigations: [...routing.investigations],
    unjudged: all.filter(({ fields }) => fields.generalises === undefined).length,
    generalise: all.filter(({ fields }) => fields.generalises === "yes").length,
  };
}

export function harvestText(counts: HarvestCounts): string {
  const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  return [
    `Harvested ${plural(counts.runs - counts.already, "failed run")} (${counts.already} already harvested before):`,
    `  infra: ${counts.infra} (a workflow that tests no code, or only a timeout or a cancel); own health's, skipped: ${counts.ownHealth}; red on no named test: ${counts.noTest}`,
    `  flakes routed: ${plural(counts.flakes, "flaky test")} to ${plural(counts.investigations.length, "investigation")}${counts.investigations.length === 0 ? "" : ` (${counts.investigations.join(", ")})`}`,
    `  real failures recorded: ${counts.real} caught by CI, ${counts.escaped} that reached main`,
    `  left for the next harvest: ${counts.waiting} not yet settled, ${counts.unread} GitHub could not read; recorded unsettled at the window's end: ${counts.unsettled}`,
    `Escape patterns: ${counts.generalise} generalise; ${counts.unjudged} wait for the agent's judgement (library list escape; library edit <id> with --title, --construct, --elsewhere, --generalises yes|no|local and --generalisesWhy).`,
  ].join("\n");
}

interface ApiRun {
  id: number; run_attempt: number; name: string; event: string; head_sha: string; head_branch: string | null; conclusion: string | null;
  created_at: string; pull_requests?: { number: number }[];
}

const GONE = /\bHTTP 4(?:04|10)\b/;

function goneAsEmpty(error: unknown): string {
  const { stderr, message } = (error ?? {}) as { stderr?: unknown; message?: unknown };
  if (GONE.test(`${String(stderr ?? "")} ${String(message ?? error)}`)) return "";
  throw error;
}

export function queuedPr(branch: string): number | undefined {
  const found = /^gh-readonly-queue\/[^/]+\/pr-(\d+)-/.exec(branch)?.[1];
  return found === undefined ? undefined : Number(found);
}

function harvestedRun(one: ApiRun, fallback: string): FailedRun {
  const pr = one.pull_requests?.[0]?.number ?? queuedPr(one.head_branch ?? "");
  return {
    id: one.id, attempt: one.run_attempt, workflow: one.name, event: one.event, head: one.head_sha, branch: one.head_branch ?? "",
    conclusion: one.conclusion ?? fallback, createdAt: one.created_at, ...(pr === undefined ? {} : { pr }),
  };
}

async function containsPr(github: GitHub, api: string, run: FailedRun, pr: number): Promise<boolean> {
  try {
    const { merge_commit_sha: merge, merged_at: merged } = (await github.json(`${api}/pulls/${pr}`)) as { merge_commit_sha: string; merged_at: string };
    if (run.event === "pull_request" && Date.parse(run.createdAt) > Date.parse(merged)) return true;
    const { status } = (await github.json(`${api}/compare/${merge}...${run.head}`)) as { status: string };
    return status === "ahead" || status === "identical";
  } catch (error) {
    return goneAsEmpty(error) === "";
  }
}

export function gitHubSource(github: GitHub, repository: string, watcher: WatcherReading, scope: ScopeRule): HarvestSource {
  const api = `repos/${repository}`;
  const listed = async (route: string): Promise<ApiRun[]> => {
    const runs: ApiRun[] = [];
    for (let page = 1; page <= 10; page++) {
      const { workflow_runs: some } = (await github.json(`${route}&per_page=100&page=${page}`)) as { workflow_runs: ApiRun[] };
      runs.push(...some);
      if (some.length < 100) break;
    }
    return runs;
  };
  const green = async (query: string, workflow: string): Promise<ApiRun[]> =>
    (await listed(`${api}/actions/runs?${query}&status=success`)).filter((one) => one.name === workflow);
  const reachesFrom = async (from: string, to: string, own: ReadonlySet<string>): Promise<(unit: string) => boolean> => {
    const { files } = (await github.json(`${api}/compare/${from}...${to}`)) as { files?: { filename: string }[] };
    const decided = scope((files ?? []).map(({ filename }) => filename).filter((file) => own.has(file)));
    return (unit) => decided.full || decided.dirs.includes(unit);
  };
  return {
    repository,
    async failedRuns(since) {
      const day = since.toISOString().slice(0, 10);
      const runs = [...await listed(`${api}/actions/runs?status=failure&created=>=${day}`), ...await listed(`${api}/actions/runs?status=timed_out&created=>=${day}`)];
      const seen = new Set<number>();
      return runs.filter((one) => !seen.has(one.id) && (seen.add(one.id), Date.parse(one.created_at) >= since.getTime())).map((one) => harvestedRun(one, "failure"));
    },
    async successfulRuns(since) {
      const day = since.toISOString().slice(0, 10);
      const runs = await listed(`${api}/actions/runs?status=success&created=>=${day}`);
      const seen = new Set<number>();
      return runs.filter((one) => CODE_WORKFLOWS.has(one.name) && !seen.has(one.id) && (seen.add(one.id), Date.parse(one.created_at) >= since.getTime())).map((one) => harvestedRun(one, "success"));
    },
    contains: (run, pr) => containsPr(github, api, run, pr),
    async facts(run) {
      const { jobs: listedJobs } = (await github.json(`${api}/actions/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`)) as {
        jobs: { id: number; name: string; conclusion: string | null; steps?: unknown[] }[];
      };
      const jobs = await Promise.all(listedJobs.map(async (job) => {
        const readLog = run.conclusion === "success"
          ? job.conclusion === "success"
          : job.conclusion === "failure" || job.conclusion === "timed_out";
        return {
          name: job.name, conclusion: job.conclusion, steps: job.steps?.length ?? 0,
          log: readLog ? await github.text(`${api}/actions/jobs/${job.id}/logs`).catch(goneAsEmpty) : "",
        };
      }));
      if (run.conclusion === "success") return { jobs, reach: new Set(), passedSameHead: true };
      const passedSameHead = (await green(`head_sha=${run.head}`, run.workflow)).length > 0;
      const number = run.pr ?? (run.event === "pull_request" && run.branch !== ""
        ? ((await github.json(`${api}/pulls?head=${repository.split("/")[0]}:${encodeURIComponent(run.branch)}&state=all&per_page=1`)) as { number: number }[])[0]?.number
        : undefined);
      if (number === undefined) return { jobs, reach: new Set(), passedSameHead };
      const named = run.pr === undefined ? { pr: number } : {};
      const pull = (await github.json(`${api}/pulls/${number}`)) as { merged?: boolean; head: { sha: string; ref: string } };
      const files: { filename: string }[] = [];
      for (let page = 1; page <= 30; page++) {
        const some = (await github.json(`${api}/pulls/${number}/files?per_page=100${page === 1 ? "" : `&page=${page}`}`)) as { filename: string }[];
        files.push(...some);
        if (some.length < 100) break;
      }
      const own = new Set(files.map(({ filename }) => filename));
      const reach = watcher.reachOf([...own]);
      if (run.event === "merge_group") {
        const { parents } = (await github.json(`${api}/commits/${run.head}`)) as { parents: { sha: string }[] };
        const shas = parents.map(({ sha }) => sha);
        const base = shas[0];
        const reached = base === undefined ? undefined : watcher.onMain(((await github.json(`${api}/compare/main...${base}`)) as { status: string }).status);
        const queue = watcher.queueOutcome({ parents: shas }, { merged: pull.merged === true, head: pull.head.sha, ...(reached === undefined ? {} : { reached }) });
        const redAt = shas[1];
        const laterGreen = pull.merged === true && redAt !== undefined && redAt !== pull.head.sha ? { head: pull.head.sha, reaches: await reachesFrom(redAt, pull.head.sha, own) } : undefined;
        return { jobs, ...named, reach, passedSameHead, queue, ...(laterGreen === undefined ? {} : { laterGreen }) };
      }
      const later = (await green(`branch=${encodeURIComponent(pull.head.ref)}&event=${run.event}`, run.workflow))
        .filter((one) => Date.parse(one.created_at) > Date.parse(run.createdAt) && one.head_sha !== run.head)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      const laterGreen = later === undefined ? undefined : { head: later.head_sha, reaches: await reachesFrom(run.head, later.head_sha, own) };
      return { jobs, ...named, reach, passedSameHead, ...(laterGreen === undefined ? {} : { laterGreen }) };
    },
  };
}
