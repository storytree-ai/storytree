import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect, useStoryKinds, type Library } from "@storytree/library";
import type { DoorWords } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";

import type { GitHub } from "@storytree/ci-health";
import { workRecords } from "@storytree/work-records";

import { escapeKinds } from "./kind.js";
import { HARVEST_FAMILIES } from "./verbs.js";

import { harvestLedger, harvestPool } from "./store.js";
import { gitHubSource, harvest, harvestText, type FailedRun, type HarvestLedger, type RunJob, type HarvestSource, type WatcherReading } from "./harvest.js";

useStoryKinds(escapeKinds);

const NOW = new Date("2026-11-17T12:00:00Z");
const REPO = "acme/shop";
const API = `repos/${REPO}`;

function failed(id: number, fields: Partial<FailedRun> = {}): FailedRun {
  return { id, attempt: 1, workflow: "CI", event: "pull_request", head: `${id}`.padStart(12, "a"), branch: "feature", conclusion: "failure", createdAt: "2026-11-17T08:00:00Z", ...fields };
}

function logOf(unit: string, tests: readonly string[]): string {
  return [`2026-11-17T08:01:00Z === ${unit} ===`, ...tests.map((one) => `2026-11-17T08:02:00Z ✖ ${one} (12ms)`), `2026-11-17T08:03:00Z FAIL    ${unit}`].join("\n");
}

function watcherOf(reading: Partial<WatcherReading> = {}): WatcherReading {
  return {
    FOLLOWERS: new Set(["verify", "automerge"]),
    reachOf: (files) => new Set(files.map((file) => /^(packages\/[^/]+)\//.exec(file)?.[1]).filter((dir): dir is string => dir !== undefined)),
    readFailures: (runs, reach) => {
      const units = new Set<string>();
      const tests = new Set<string>();
      const where: Record<string, string> = {};
      for (const job of runs.flatMap((one) => one.jobs)) {
        let heading: string | undefined;
        for (const line of job.log.split("\n")) {
          heading = /\s=== (packages\/[^/\s]+) ===\s*$/.exec(line)?.[1] ?? heading;
          const unit = /\sFAIL {4}(\S+)/.exec(line)?.[1];
          if (unit !== undefined) units.add(unit);
          const test = /✖ (.*) \(\d+ms\)$/.exec(line)?.[1];
          if (test !== undefined) {
            tests.add(test);
            if (heading !== undefined) where[test] ??= heading;
          }
        }
      }
      return { outside: units.size > 0 && [...units].every((unit) => !reach.has(unit)), units: [...units], tests: [...tests], where };
    },
    queueOutcome: (red, { merged, head, reached }) => {
      if (reached === false) return "ahead";
      if (!merged || reached !== true || red.parents[1] === undefined) return "unknown";
      return red.parents[1] === head ? "flake" : "real";
    },
    onMain: (status) => {
      if (status === "behind" || status === "identical") return true;
      if (status === "diverged" || status === "ahead") return false;
      throw new Error(`compare with main read ${status}`);
    },
    ...reading,
  };
}

function libraryOf(increments: object[] = [], patterns: object[] = [], arcs: object[] = [], frictions: object[] = [], cutover?: object) {
  const flakes: Record<string, unknown>[] = [];
  const written: { kind: string; fields: Record<string, any> }[] = [];
  const tree = { stories: [{ id: "story_aaaaaaaaaaaa", title: "Shop", capabilities: [{ id: "capability_s", title: "2 · Cart", contracts: [{ id: "contract_aaaaaaaaaaaa", title: "2.1 · Totals" }] }] }] };
  const library = {
    projectTree: async () => tree,
    prCutover: async () => cutover,
    investigateFlake: async (flake: Record<string, unknown>) => (flakes.push(flake), `increment_${String(flake.test).length.toString(16).padStart(12, "0")}`),
    writeKnowledge: async (kind: string, fields: Record<string, any>) => (written.push({ kind, fields }), { id: `escape_${written.length.toString().padStart(12, "0")}`, type: kind, fields }),
    list: async (kind: string) => structuredClone(kind === "escape" ? patterns : kind === "increment" ? increments : kind === "arc" ? arcs : kind === "friction" ? frictions : []),
    editIncrement: async (id: string, change: Record<string, any> | ((stored: Record<string, any>) => Record<string, any>)) => {
      const record = (increments as { id: string; fields: Record<string, any> }[]).find((one) => one.id === id)!;
      const { appendBody, ...edit } = typeof change === "function" ? change(structuredClone(record.fields)) : change;
      record.fields = { ...record.fields, ...edit, ...(appendBody === undefined ? {} : { body: `${record.fields.body}\n\n${appendBody}` }) };
      return structuredClone(record);
    },
  };
  return { library: library as unknown as Library, flakes, written };
}

function memoryLedger(): HarvestLedger & { rows: Map<number, string> } {
  const rows = new Map<number, string>();
  return { rows, harvested: async (ids) => new Set(ids.filter((id) => rows.has(id))), mark: async (marked) => { for (const { id, sorted } of marked) if (!rows.has(id)) rows.set(id, sorted); } };
}

function gitHub(routes: Record<string, unknown>): GitHub & { asked: string[] } {
  const asked: string[] = [];
  const answer = (route: string) => {
    asked.push(route);
    if (!(route in routes)) throw new Error(`no route ${route}`);
    return routes[route];
  };
  return { asked, json: async (route) => answer(route), text: async (route) => String(answer(route)) };
}

const scope = (files: readonly string[]) => {
  const dirs = new Set(files.map((file) => /^(packages\/[^/]+)\//.exec(file)?.[1]).filter((dir): dir is string => dir !== undefined));
  if (dirs.has("packages/lib")) dirs.add("packages/shop");
  return { full: false, dirs: [...dirs] };
};

test("1.1 · The harvest counts a failed run of a workflow that tests no code, or one only a timeout or cancel failed, as infra, skips own health's, and harvests a run only once", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const db = await harvestPool(storytree);
  const project = `t-${randomBytes(4).toString("hex")}`;
  t.after(async () => {
    try { await db.query("DELETE FROM ci_harvested WHERE project = $1", [project]); } finally { await storytree.close(); }
  });
  const runs = [
    failed(1, { workflow: "Release installed app", event: "push" }),
    failed(2, { workflow: "Own health", event: "schedule" }),
    failed(3, { conclusion: "timed_out" }),
    failed(4, { event: "merge_group", branch: "gh-readonly-queue/main/pr-40-0123abc" }),
    failed(5, { pr: 50 }),
    failed(6, { createdAt: "2026-11-01T08:00:00Z" }),
    failed(7),
    failed(8, { pr: 80 }),
    failed(9, { pr: 90 }),
  ];
  const jobs: Record<number, RunJob[]> = {
    4: [{ name: "verify on Linux", conclusion: "cancelled", steps: 5, log: "" }, { name: "verify on Windows", conclusion: "timed_out", steps: 5, log: "" }],
    5: [{ name: "verify on Linux", conclusion: "failure", steps: 5, log: "2026-11-17T08:00:00Z error TS2322: Type 'string' is not assignable" }],
    8: [{ name: "verify on Linux", conclusion: "cancelled", steps: 5, log: "" }, { name: "verify on Windows", conclusion: "timed_out", steps: 5, log: "" }, { name: "verify", conclusion: "failure", steps: 3, log: "" }, { name: "automerge", conclusion: "failure", steps: 3, log: "" }],
    9: [{ name: "verify on Linux", conclusion: "success", steps: 5, log: "" }, { name: "verify on Windows", conclusion: "success", steps: 5, log: "" }, { name: "verify", conclusion: "failure", steps: 3, log: "" }],
  };
  const api = (one: FailedRun) => ({ id: one.id, run_attempt: 1, name: one.workflow, event: one.event, head_sha: one.head, head_branch: one.branch, conclusion: one.conclusion, created_at: one.createdAt, pull_requests: one.pr === undefined ? [] : [{ number: one.pr }] });
  const page = (some: FailedRun[]) => ({ workflow_runs: [...some, ...Array.from({ length: 100 - some.length }, () => runs[0]!)].map(api) });
  const listing = gitHub({
    [`${API}/actions/runs?status=failure&created=>=2026-11-10&per_page=100&page=1`]: page([...runs.filter(({ id }) => id !== 3), runs[2]!]),
    ...Object.fromEntries(Array.from({ length: 9 }, (_, at) => [`${API}/actions/runs?status=failure&created=>=2026-11-10&per_page=100&page=${at + 2}`, page([])])),
    [`${API}/actions/runs?status=timed_out&created=>=2026-11-10&per_page=100&page=1`]: { workflow_runs: [api(runs[2]!)] },
  });
  const read: number[] = [];
  const named: (number | undefined)[] = [];
  const source: HarvestSource = {
    failedRuns: gitHubSource(listing, REPO, watcherOf(), scope).failedRuns,
    facts: async (run) => {
      read.push(run.id);
      if (run.id === 7) throw new Error("GitHub answered 502");
      named.push(run.pr);
      return { jobs: jobs[run.id]!, reach: new Set(), passedSameHead: false };
    },
  };
  const { library, flakes, written } = libraryOf();
  const ledger = harvestLedger(db, project, () => NOW);
  const watcher = watcherOf();

  const first = await harvest({ library, source, ledger, watcher, now: NOW });
  assert.deepEqual({ runs: first.runs, infra: first.infra, ownHealth: first.ownHealth, noTest: first.noTest, already: first.already, unread: first.unread }, { runs: 8, infra: 4, ownHealth: 1, noTest: 2, already: 0, unread: 1 },
    "the release run, the timed-out run, the run whose jobs only timed out or were cancelled and the run where only jobs that follow others failed beside them are infra; a run whose only red job is verify is red on no named test; own health's is skipped; one before the window is not listed; one GitHub could not be read for is counted");
  assert.deepEqual(read, [4, 5, 7, 8, 9], "only a CI run's jobs are read");
  assert.ok(listing.asked.some((route) => route.endsWith("page=10")) && !listing.asked.some((route) => route.endsWith("page=11")), "ten pages of failed runs are read, and no more");
  assert.deepEqual(named, [40, 50, 80, 90], "a merge-queue run's pull request is the one its branch names, a pull request run's the one GitHub lists");
  assert.deepEqual(flakes, [], "nothing here is a flake");
  assert.deepEqual(written, [], "nor a real failure");
  const text = harvestText(first);
  assert.match(text, /^Harvested 8 failed runs \(0 already harvested before\):/);
  assert.match(text, /1 GitHub could not read/);
  assert.match(text, /infra: 4 \(a workflow that tests no code, or only a timeout or a cancel\); own health's, skipped: 1; red on no named test: 2/, "both counts are printed");
  const { rows } = await db.query<{ run_id: string; sorted: string }>("SELECT run_id, sorted FROM ci_harvested WHERE project = $1 ORDER BY run_id", [project]);
  assert.deepEqual(rows.map(({ run_id, sorted }) => [Number(run_id), sorted]), [[1, "infra"], [2, "own-health"], [3, "infra"], [4, "infra"], [5, "no-test"], [8, "infra"], [9, "no-test"]]);

  read.length = 0;
  const again = await harvest({ library, source, ledger, watcher, now: NOW });
  assert.deepEqual({ already: again.already, infra: again.infra, ownHealth: again.ownHealth, noTest: again.noTest }, { already: 7, infra: 0, ownHealth: 0, noTest: 0 }, "a run harvested once is never sorted again");
  assert.deepEqual(read, [7], "nor read again, while one GitHub could not be read for is read again");
  assert.match(harvestText(again), /^Harvested 1 failed run \(7 already harvested before\):/);

  const harvestVerb = HARVEST_FAMILIES[0]!.verbs.find((one) => "name" in one.command && one.command.name === "ci")!;
  const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
  const folder = mkdtempSync(path.join(tmpdir(), "ci-harvest-"));
  t.after(() => removeTemp(folder));
  execFileSync("git", ["init", "-q", folder]);
  const context = { library, project, session: "test", folder };
  assert.match((await harvestVerb.act({}, context, words)).text, /no GitHub origin, so storytree has no failed CI runs to harvest; nothing was sorted/);
  execFileSync("git", ["-C", folder, "remote", "add", "origin", "https://github.com/acme/shop.git"]);
  await assert.rejects(harvestVerb.act({}, context, words), /kept beside the library, and this door has no library server open/);
  await assert.rejects(harvestVerb.act({}, { ...context, server: storytree }, words), /this door hands it no watcher/, "a door that hands the verb no watcher is refused, never reaching for one itself");
});

test("1.2 · The harvest sends each flaky failing test of a CI run to its one investigation, sorted by the watcher's own reading", async () => {
  const runs = [
    failed(11, { pr: 7 }),
    failed(12, { pr: 8 }),
    failed(13, { pr: 9, event: "merge_group", branch: "gh-readonly-queue/main/pr-9-cafe" }),
    failed(14, { pr: 10 }),
  ];
  const queueCommit = runs[2]!.head;
  const job = (id: number, tests: string[]) => ({ [`${API}/actions/runs/${id}/attempts/1/jobs?per_page=100`]: { jobs: [{ id: id * 10, name: "verify on Linux", conclusion: "failure", steps: [{}, {}] }] }, [`${API}/actions/jobs/${id * 10}/logs`]: logOf("packages/shop", tests) });
  const none = { workflow_runs: [] };
  const github = gitHub({
    ...job(11, ["2.1 · totals add up"]), ...job(12, ["2.1 · totals add up", "a test with no number"]), ...job(13, ["2.1 · totals round"]),
    [`${API}/actions/runs?head_sha=${runs[0]!.head}&status=success&per_page=100&page=1`]: none,
    [`${API}/pulls/7`]: { merged: false, head: { sha: runs[0]!.head, ref: "web" } },
    [`${API}/pulls/7/files?per_page=100`]: [{ filename: "packages/web/src/page.ts" }],
    [`${API}/actions/runs?branch=web&event=pull_request&status=success&per_page=100&page=1`]: none,
    [`${API}/actions/runs?head_sha=${runs[1]!.head}&status=success&per_page=100&page=1`]: { workflow_runs: [{ id: 99, name: "CI", head_sha: runs[1]!.head, created_at: "2026-11-17T09:00:00Z" }] },
    [`${API}/pulls/8`]: { merged: true, head: { sha: runs[1]!.head, ref: "shop" } },
    [`${API}/pulls/8/files?per_page=100`]: [{ filename: "packages/shop/src/cart.ts" }],
    [`${API}/actions/runs?branch=shop&event=pull_request&status=success&per_page=100&page=1`]: none,
    [`${API}/actions/runs?head_sha=${queueCommit}&status=success&per_page=100&page=1`]: none,
    [`${API}/pulls/9`]: { merged: true, head: { sha: "f".repeat(40), ref: "nine" } },
    [`${API}/pulls/9/files?per_page=100`]: [{ filename: "packages/shop/src/cart.ts" }],
    [`${API}/commits/${queueCommit}`]: { parents: [{ sha: "b".repeat(40) }, { sha: "f".repeat(40) }] },
    [`${API}/compare/main...${"b".repeat(40)}`]: { status: "behind" },
    ...job(14, ["2.1 · totals add up", "2.2 · checkout"]),
    [`${API}/actions/runs?head_sha=${runs[3]!.head}&status=success&per_page=100&page=1`]: none,
    [`${API}/pulls/10`]: { merged: false, head: { sha: runs[3]!.head, ref: "ten" } },
    [`${API}/pulls/10/files?per_page=100`]: [{ filename: "packages/shop/src/cart.ts" }],
    [`${API}/actions/runs?branch=ten&event=pull_request&status=success&per_page=100&page=1`]: none,
  });
  const watcher = watcherOf();
  const source = gitHubSource(github, REPO, watcher, scope);
  const investigation = { id: "arc_999999999999", fields: { title: 'The flaky test "2.2 · checkout" passes reliably' } };
  const closedOne = { id: "arc_888888888888", fields: { title: 'The flaky test "2.3 · fixed long ago" passes reliably' } };
  const { library, flakes, written } = libraryOf([
    { id: "increment_999999999999", fields: { arc: investigation.id, status: "active", title: "Find why it flakes" } },
    { id: "increment_888888888888", fields: { arc: closedOne.id, status: "closed", title: "Found it" } },
  ], [], [investigation, closedOne]);
  const counts = await harvest({ library, source: { failedRuns: async () => runs, facts: source.facts }, ledger: memoryLedger(), watcher, now: NOW });

  assert.deepEqual(flakes.map(({ test, story, contract, of, seen }) => ({ test, story, contract, of, seen })), [
    { test: "2.1 · totals add up", story: "story_aaaaaaaaaaaa", contract: "contract_aaaaaaaaaaaa", of: undefined, seen: "run 11" },
    { test: "2.1 · totals add up", story: "story_aaaaaaaaaaaa", contract: "contract_aaaaaaaaaaaa", of: undefined, seen: "run 12" },
    { test: "a test with no number", story: "story_aaaaaaaaaaaa", contract: undefined, of: undefined, seen: "run 12" },
    { test: "2.1 · totals round", story: "story_aaaaaaaaaaaa", contract: "contract_aaaaaaaaaaaa", of: undefined, seen: "run 13" },
    { test: "2.1 · totals add up", story: "story_aaaaaaaaaaaa", contract: "contract_aaaaaaaaaaaa", of: undefined, seen: "run 14" },
    { test: "2.2 · checkout", story: "story_aaaaaaaaaaaa", contract: undefined, of: undefined, seen: "run 14" },
  ], "each flaky test goes to its one investigation, under the story owning its unit, with the run as what names it");
  assert.match(String(flakes[4]!.evidence), /it flaked in run 11 too/, "a test that flaked in another run of the window is a flake here too");
  assert.match(String(flakes[5]!.evidence), /under investigation as a flaky test \(arc_999999999999\)/, "so is one whose investigation is open");
  assert.match(String(flakes[0]!.evidence), /run 11 \(PR #7\) at a{10}11 \(pull_request\): the harvest read it as a flake, since it failed outside what its pull request changes/);
  assert.match(String(flakes[1]!.evidence), /passed on a rerun, unchanged/);
  assert.match(String(flakes[3]!.evidence), /merge queue's red merged at the head it was red at/);
  assert.equal(flakes.every(({ by }) => by === "storytree redblue ci"), true);
  assert.deepEqual(written, [], "no flake is recorded as an escape pattern");
  assert.equal(counts.flakes, 6);
  assert.match(harvestText(counts), /flakes routed: 6 flaky tests to 4 investigations/);
});

test("1.2 · A forward-slash file failure joins the open investigation whose title names it with backslashes", async () => {
  const file = "packages/cli/src/front-door.test.ts";
  const run = failed(62, { event: "push", branch: "main" });
  const investigation = { id: "arc_14ec44924dc5", fields: { title: 'The flaky test "packages\\cli\\src\\front-door.test.ts" passes reliably' } };
  const { library, flakes } = libraryOf([
    { id: "increment_2d1df8740e5c", fields: { arc: investigation.id, status: "active", title: "Find why it flakes" } },
  ], [], [investigation]);
  const facts: HarvestSource["facts"] = async () => ({
    jobs: [{ name: "verify on Linux", conclusion: "failure", steps: 2, log: logOf("packages/cli", [file]) }], reach: new Set(), passedSameHead: false,
  });

  await harvest({ library, source: { failedRuns: async () => [run], facts }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  assert.deepEqual(flakes.map(({ test, seen, evidence }) => ({ test, seen, evidence })), [{
    test: "packages\\cli\\src\\front-door.test.ts",
    seen: "run 62",
    evidence: "run 62 at aaaaaaaaaa62 (push): the harvest read it as a flake, since it is under investigation as a flaky test (arc_14ec44924dc5).",
  }], "the failure joins the existing investigation instead of parking a second one for the same file");
});

test("1.2 · A flaky test whose file name an open increment on another arc names joins that increment, and one only a closed increment names parks its own investigation", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  t.after(async () => {
    try { await storytree.dropProject(project); } finally { await storytree.close(); }
  });
  const library = await storytree.openProject(project);
  const hung = "packages/forest/src/view/forest-view-painted.test.ts";
  const fixed = "packages/forest/src/view/forest-view-framed.test.ts";
  const handArc = await workRecords(library).createArc({ title: "Forest view painting is reliable on Windows", intent: "It paints", endState: "It paints on CI" });
  const open = await workRecords(library).addIncrement({ arc: handArc.id, title: "forest-view-painted.test.ts still hangs on Windows CI after #1384: find why", objective: "Find why it hangs", body: "Seen in run 5." });
  const doneArc = await workRecords(library).createArc({ title: "Forest view framing is reliable", intent: "It frames", endState: "It frames on CI" });
  const done = await workRecords(library).addIncrement({ arc: doneArc.id, title: "forest-view-framed.test.ts hung once", objective: "Find why it hung", body: "Seen in run 6." });
  await workRecords(library).closeIncrement(done.id, { disposition: "withdrawn", note: "the test was fixed" });
  const run = failed(71, { event: "push", branch: "main" });
  const facts: HarvestSource["facts"] = async () => ({
    jobs: [{ name: "verify on Linux", conclusion: "failure", steps: 2, log: logOf("packages/forest", [hung, fixed]) }], reach: new Set(), passedSameHead: false,
  });

  const counts = await harvest({ library, source: { failedRuns: async () => [run], facts }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  const flaky = (file: string) => `The flaky test "${file}" passes reliably`;
  const arcs = (await workRecords(library).listArcs()).map(({ fields }) => fields.title);
  assert.equal(arcs.includes(flaky(hung)), false, "no arc is made for a file an open increment on another arc already names");
  assert.equal(arcs.includes(flaky(fixed)), true, "a file only a closed increment names is a new investigation");
  const joined = (await workRecords(library).listIncrements()).find(({ id }) => id === open.id)!;
  assert.match(joined.fields.body, /^Seen in run 5\.\n- run 71 at aaaaaaaaaa71 \(push\): the harvest read it as a flake, since it failed outside what its pull request changes\.$/, "the run's evidence is added to the open increment's body");
  const parked = [...counts.investigations].filter((id) => id !== open.id);
  assert.equal(counts.flakes, 2);
  assert.equal(counts.investigations.length, 2, "the open increment and the one new investigation");
  assert.equal(parked.length, 1);
  const second = (await workRecords(library).listIncrements()).find(({ id }) => id === parked[0])!;
  assert.equal(second.fields.title, `Find why "${fixed}" flakes, and fix the test`);
});

test("1.2 · The harvest sorts a failing test as the watcher it is handed reads the run, whatever the run's own log says", async () => {
  const run = failed(61, { event: "push", branch: "main" });
  const reading = (outside: boolean) => {
    const asked: { runs: unknown; reach: ReadonlySet<string> }[] = [];
    const watcher = watcherOf({
      readFailures: (runs, reach) => (asked.push({ runs, reach }), { outside, units: ["packages/canned"], tests: ["7.7 · canned reading"], where: { "7.7 · canned reading": "packages/canned" } }),
    });
    return { asked, watcher };
  };
  const jobs: RunJob[] = [{ name: "verify on Linux", conclusion: "failure", steps: 3, log: "nothing the log names" }];
  const facts: HarvestSource["facts"] = async () => ({ jobs, reach: new Set(["packages/elsewhere"]), passedSameHead: false });
  const sorted = async (outside: boolean) => {
    const { asked, watcher } = reading(outside);
    const { library, flakes, written } = libraryOf();
    const counts = await harvest({ library, source: { failedRuns: async () => [run], facts }, ledger: memoryLedger(), watcher, now: NOW });
    return { asked, flakes, written, counts };
  };

  const outside = await sorted(true);
  assert.deepEqual(outside.flakes.map(({ test, seen }) => ({ test, seen })), [{ test: "7.7 · canned reading", seen: "run 61" }], "a reading outside what the pull request changes sends the test the watcher names to its investigation");
  assert.match(String(outside.flakes[0]!.evidence), /since it failed outside what its pull request changes/);
  assert.deepEqual(outside.asked, [{ runs: [{ id: 61, attempt: 1, repo: "", jobs }], reach: new Set(["packages/elsewhere"]) }], "the watcher is asked once, for the run's jobs and the reach its facts hold");
  assert.equal(outside.counts.flakes, 1);

  const inside = await sorted(false);
  assert.deepEqual(inside.flakes, [], "a reading inside what the pull request changes sends nothing to an investigation");
  assert.deepEqual(inside.written, [], "nor records it, while it is undecided");
  assert.deepEqual({ flakes: inside.counts.flakes, waiting: inside.counts.waiting, real: inside.counts.real }, { flakes: 0, waiting: 1, real: 0 });
});

test("1.2 · A failed CI run on no pull request is sorted by the watcher's reading of an empty reach, with no pull request read", async () => {
  const runs = [
    failed(31, { event: "push", branch: "main" }),
    failed(32, { branch: "gone" }),
  ];
  const job = (id: number, test: string) => ({ [`${API}/actions/runs/${id}/attempts/1/jobs?per_page=100`]: { jobs: [{ id: id * 10, name: "verify on Linux", conclusion: "failure", steps: [{}] }] }, [`${API}/actions/jobs/${id * 10}/logs`]: logOf("packages/shop", [test]) });
  const none = { workflow_runs: [] };
  const github = gitHub({
    ...job(31, "2.1 · totals add up"), ...job(32, "2.4 · prices show"),
    [`${API}/actions/runs?head_sha=${runs[0]!.head}&status=success&per_page=100&page=1`]: none,
    [`${API}/actions/runs?head_sha=${runs[1]!.head}&status=success&per_page=100&page=1`]: none,
    [`${API}/pulls?head=acme:gone&state=all&per_page=1`]: [],
  });
  const watcher = watcherOf();
  const source = gitHubSource(github, REPO, watcher, scope);
  const { library, flakes, written } = libraryOf();
  const ledger = memoryLedger();
  const counts = await harvest({ library, source: { failedRuns: async () => runs, facts: source.facts }, ledger, watcher, now: NOW });

  assert.deepEqual(github.asked.filter((route) => route.includes("/pulls")), [`${API}/pulls?head=acme:gone&state=all&per_page=1`],
    "only the pull request run's branch is looked up, and with none found no pull request is read");
  for (const run of runs) {
    const facts = await source.facts(run);
    assert.deepEqual({ pr: facts.pr, reach: [...facts.reach], queue: facts.queue, laterGreen: facts.laterGreen }, { pr: undefined, reach: [], queue: undefined, laterGreen: undefined }, `run ${run.id} reads no pull request`);
  }
  assert.equal(counts.unread, 0, "a run on no pull request is read, not counted as one GitHub could not read");
  assert.deepEqual(flakes.map(({ test, seen }) => ({ test, seen })), [{ test: "2.1 · totals add up", seen: "run 31" }, { test: "2.4 · prices show", seen: "run 32" }],
    "with nothing its pull request changes, every failing unit is outside it, so the watcher's reading sends each test to its investigation");
  assert.match(String(flakes[0]!.evidence), /^run 31 at a{10}31 \(push\): the harvest read it as a flake/, "its evidence names no pull request");
  assert.match(String(flakes[1]!.evidence), /^run 32 at a{10}32 \(pull_request\): /);
  assert.deepEqual(written, [], "nothing is recorded as an escape pattern");
  assert.deepEqual([...ledger.rows], [[31, "flake"], [32, "flake"]], "both runs are harvested, so neither is read again");
  assert.deepEqual({ flakes: counts.flakes, real: counts.real, waiting: counts.waiting, unsettled: counts.unsettled }, { flakes: 2, real: 0, waiting: 0, unsettled: 0 });
});

test("1.3 · The harvest records each real failure, and each increment closed as landed fixing an escape (never one still open, or closed withdrawn or failed), as one unjudged escape pattern", async () => {
  const runs = [
    failed(21, { branch: "b20" }),
    failed(23, { pr: 22 }),
    failed(25, { pr: 24 }),
    failed(27, { pr: 26, createdAt: "2026-11-11T06:00:00Z" }),
    failed(29, { pr: 28, event: "merge_group", branch: "gh-readonly-queue/main/pr-28-b0b" }),
  ];
  const job = (id: number, test = "2.1 · totals add up") => ({ [`${API}/actions/runs/${id}/attempts/1/jobs?per_page=100`]: { jobs: [{ id: id * 10, name: "verify on Linux", conclusion: "failure", steps: [{}] }] }, [`${API}/actions/jobs/${id * 10}/logs`]: logOf("packages/shop", [test]) });
  const none = { workflow_runs: [] };
  const pull = (pr: number, head: string, later?: { sha: string; at: string }, files = ["packages/shop/src/cart.ts"]) => ({
    [`${API}/actions/runs?head_sha=${head}&status=success&per_page=100&page=1`]: none,
    [`${API}/pulls/${pr}`]: { merged: false, head: { sha: later?.sha ?? head, ref: `b${pr}` } },
    [`${API}/pulls/${pr}/files?per_page=100`]: files.map((filename) => ({ filename })),
    [`${API}/actions/runs?branch=b${pr}&event=pull_request&status=success&per_page=100&page=1`]: { workflow_runs: later === undefined ? [] : [
      { id: pr * 100 + 2, name: "CI", head_sha: "9".repeat(40), created_at: "2026-11-17T11:00:00Z" },
      { id: pr * 100, name: "CI", head_sha: head, created_at: "2026-11-17T07:00:00Z" },
      { id: pr * 100 + 1, name: "CI", head_sha: later.sha, created_at: later.at },
    ] },
  });
  const github = gitHub({
    ...job(21), ...job(23, "2.4 · prices show"), ...job(25), ...job(27),
    [`${API}/pulls?head=acme:b20&state=all&per_page=1`]: [{ number: 20 }],
    ...pull(20, runs[0]!.head, { sha: "c".repeat(40), at: "2026-11-17T10:00:00Z" }, ["packages/shop/src/cart.ts", "packages/lib/src/round.ts", ...Array<string>(98).fill("packages/shop/src/cart.ts")]),
    ...Object.fromEntries(Array.from({ length: 29 }, (_, at) => [`${API}/pulls/20/files?per_page=100&page=${at + 2}`, Array(100).fill({ filename: "packages/shop/src/cart.ts" })])),
    [`${API}/compare/${runs[0]!.head}...${"c".repeat(40)}`]: { files: [{ filename: "packages/lib/src/round.ts" }] },
    ...pull(22, runs[1]!.head, { sha: "d".repeat(40), at: "2026-11-17T10:00:00Z" }),
    [`${API}/compare/${runs[1]!.head}...${"d".repeat(40)}`]: { files: [{ filename: "packages/lib/src/round.ts" }] },
    ...pull(24, runs[2]!.head), ...pull(26, runs[3]!.head),
    ...job(29, "2.5 · totals carry"),
    [`${API}/actions/runs?head_sha=${runs[4]!.head}&status=success&per_page=100&page=1`]: none,
    [`${API}/pulls/28`]: { merged: true, head: { sha: "f".repeat(40), ref: "b28" } },
    [`${API}/pulls/28/files?per_page=100`]: [{ filename: "packages/shop/src/carry.ts" }],
    [`${API}/commits/${runs[4]!.head}`]: { parents: [{ sha: "b".repeat(40) }, { sha: "e".repeat(40) }] },
    [`${API}/compare/main...${"b".repeat(40)}`]: { status: "behind" },
    [`${API}/compare/${"e".repeat(40)}...${"f".repeat(40)}`]: { files: [{ filename: "packages/shop/src/carry.ts" }] },
  });
  const watcher = watcherOf();
  const source = gitHubSource(github, REPO, watcher, scope);
  const increments = [
    { id: "increment_eeeeeeeeeeee", fields: { title: "Fix the rounding that reached main", status: "closed", outcome: { date: "2026-11-17", disposition: "landed" }, escape: { causedBy: "#940", commit: "abcdef1", story: "story_aaaaaaaaaaaa" } } },
    { id: "increment_ffffffffffff", fields: { title: "Nothing escaped here", escape: "none" } },
    { id: "increment_111111111111", fields: { title: "Not landed" } },
    ...[
      ["increment_333333333333", "Escape fix being built", { status: "active" }],
      ["increment_444444444444", "Escape fix proposed", { status: "proposal", parked: "2026-11-16" }],
      ["increment_555555555555", "Escape fix held", { status: "proposal", parked: "2026-11-16", heldOn: ["question_aaaaaaaaaaaa"] }],
      ["increment_666666666666", "Escape fix waiting", { status: "active", waits: [{ on: "capability_s", reason: "its claim" }] }],
      ["increment_777777777777", "Escape fix withdrawn", { status: "closed", outcome: { date: "2026-11-17", disposition: "withdrawn" } }],
      ["increment_888888888888", "Escape fix failed", { status: "closed", outcome: { date: "2026-11-17", disposition: "failed" } }],
    ].map(([id, title, rest], at) => ({ id, fields: { title, ...(rest as object), escape: { causedBy: `#${950 + at}`, story: "story_aaaaaaaaaaaa" } } })),
  ];
  const judged = { fields: { instance: { escape: "increment_222222222222" }, caughtAt: "escaped", generalises: "yes" } };
  const { library, flakes, written } = libraryOf([...increments, { id: "increment_222222222222", fields: { title: "Already recorded", status: "closed", outcome: { date: "2026-11-17", disposition: "landed" }, escape: { causedBy: "#800", story: "story_aaaaaaaaaaaa" } } }], [judged]);
  const ledger = memoryLedger();
  const counts = await harvest({ library, source: { failedRuns: async () => runs, facts: source.facts }, ledger, watcher, now: NOW });

  assert.deepEqual(written.map(({ kind, fields }) => ({ kind, instance: fields.instance, caughtAt: fields.caughtAt, generalises: fields.generalises })), [
    { kind: "escape", instance: { run: 21, pr: 20, head: runs[0]!.head, test: "2.1 · totals add up", contract: "contract_aaaaaaaaaaaa", story: "story_aaaaaaaaaaaa", capability: "capability_s" }, caughtAt: "ci", generalises: undefined },
    { kind: "escape", instance: { run: 29, pr: 28, head: runs[4]!.head, test: "2.5 · totals carry", story: "story_aaaaaaaaaaaa" }, caughtAt: "ci", generalises: undefined },
    { kind: "escape", instance: { pr: 940, head: "abcdef1", story: "story_aaaaaaaaaaaa", escape: "increment_eeeeeeeeeeee" }, caughtAt: "escaped", generalises: undefined },
  ], "a real failure CI caught, with its instance; an increment landed fixing an escape, caught-at escaped; one still open, withdrawn or failed is not; one already recorded is not recorded again; none is judged by the harvest");
  assert.match(written[0]!.fields.reasoning, /failed at a{10}21 and passed only at c{12}, once the pull request changed code packages\/shop reaches/);
  assert.deepEqual(flakes.map(({ seen }) => seen), ["run 23"], "green later with no change of its pull request's own reaching its unit, it is a flake");
  assert.deepEqual([...ledger.rows], [[21, "real"], [23, "flake"], [27, "unsettled"], [29, "real"]], "a run nothing settles yet is not marked, so the next harvest reads it again; one at the window's end is marked unsettled");
  assert.deepEqual({ real: counts.real, escaped: counts.escaped, waiting: counts.waiting, unsettled: counts.unsettled, unjudged: counts.unjudged, generalise: counts.generalise },
    { real: 2, escaped: 1, waiting: 1, unsettled: 1, unjudged: 3, generalise: 1 });
  const text = harvestText(counts);
  assert.match(text, /real failures recorded: 2 caught by CI, 1 that reached main/);
  assert.match(text, /Escape patterns: 1 generalise; 3 wait for the agent's judgement/);

  const recorded = written.map(({ fields }) => ({ fields }));
  const again = await harvest({ library: libraryOf(increments, recorded).library, source: { failedRuns: async () => runs, facts: source.facts }, ledger, watcher, now: NOW });
  assert.deepEqual({ already: again.already, real: again.real, escaped: again.escaped, waiting: again.waiting }, { already: 4, real: 0, escaped: 0, waiting: 1 }, "harvested again, nothing is recorded twice");
  const lost = await harvest({ library: libraryOf(increments, recorded).library, source: { failedRuns: async () => runs, facts: source.facts }, ledger: memoryLedger(), watcher, now: NOW });
  assert.deepEqual({ already: lost.already, real: lost.real, escaped: lost.escaped }, { already: 0, real: 0, escaped: 0 }, "with the harvested runs lost, a real failure already recorded is still not recorded again");
});

test("1.4 · The harvest records each failing test of a red property-checks nightly run as a real failure, its head's green rerun notwithstanding, and a nightly run that only timed out or was cancelled as infra", async () => {
  const NIGHTLY = "Property checks nightly";
  const runs = [
    failed(41, { workflow: NIGHTLY, event: "schedule", branch: "main" }),
    failed(42, { workflow: NIGHTLY, event: "schedule", branch: "main", conclusion: "timed_out" }),
    failed(43, { workflow: NIGHTLY, event: "schedule", branch: "main" }),
  ];
  const github = gitHub({
    [`${API}/actions/runs/41/attempts/1/jobs?per_page=100`]: { jobs: [{ id: 410, name: "property checks, nightly tier", conclusion: "failure", steps: [{}, {}] }] },
    [`${API}/actions/jobs/410/logs`]: logOf("packages/shop", ["2.1 · totals add up", "2.5 · totals carry"]),
    [`${API}/actions/runs?head_sha=${runs[0]!.head}&status=success&per_page=100&page=1`]: { workflow_runs: [
      { id: 44, name: NIGHTLY, head_sha: runs[0]!.head, created_at: "2026-11-17T09:00:00Z" },
    ] },
    [`${API}/actions/runs/43/attempts/1/jobs?per_page=100`]: { jobs: [
      { id: 430, name: "property checks, nightly tier", conclusion: "cancelled", steps: [{}] },
      { id: 431, name: "property checks, nightly tier", conclusion: "timed_out", steps: [{}] },
    ] },
    [`${API}/actions/jobs/431/logs`]: "",
    [`${API}/actions/runs?head_sha=${runs[2]!.head}&status=success&per_page=100&page=1`]: { workflow_runs: [] },
  });
  const watcher = watcherOf();
  const source = gitHubSource(github, REPO, watcher, scope);
  const { library, flakes, written } = libraryOf();
  const ledger = memoryLedger();
  const counts = await harvest({ library, source: { failedRuns: async () => runs, facts: source.facts }, ledger, watcher, now: NOW });

  assert.deepEqual(written.map(({ kind, fields }) => ({ kind, instance: fields.instance, caughtAt: fields.caughtAt, generalises: fields.generalises })), [
    { kind: "escape", instance: { run: 41, head: runs[0]!.head, test: "2.1 · totals add up", contract: "contract_aaaaaaaaaaaa", story: "story_aaaaaaaaaaaa", capability: "capability_s" }, caughtAt: "ci", generalises: undefined },
    { kind: "escape", instance: { run: 41, head: runs[0]!.head, test: "2.5 · totals carry", story: "story_aaaaaaaaaaaa" }, caughtAt: "ci", generalises: undefined },
  ], "each failing test of the red nightly run is one unjudged escape pattern, on no pull request");
  for (const { fields } of written) {
    assert.match(fields.reasoning, /^Real, not a flake: .*fresh seed/, "its reasoning says a fresh seed found it");
    assert.match(fields.description, /on Property checks nightly \(schedule\)/);
  }
  assert.deepEqual(flakes, [], "no failing test of it is sent to a flake investigation, though its head passed on a rerun");
  assert.deepEqual([...ledger.rows], [[41, "real"], [42, "infra"], [43, "infra"]], "the red run is harvested real; the timed-out and cancelled ones infra");
  assert.deepEqual({ infra: counts.infra, real: counts.real, flakes: counts.flakes, noTest: counts.noTest, waiting: counts.waiting, unsettled: counts.unsettled },
    { infra: 2, real: 2, flakes: 0, noTest: 0, waiting: 0, unsettled: 0 });
  assert.match(harvestText(counts), /real failures recorded: 2 caught by CI, 0 that reached main/);
});

test("1.5 · The harvest adds a run's flaky test to an earlier increment, open or landed, whose title names the test and whose body, or a friction it remedies, names the run, instead of parking another investigation", async () => {
  const CAPTURE = "2.9 · capture settling awaits each requested frame after invalidating the globe";
  const UNNUMBERED = "a test with no number";
  const failing: Record<number, string> = { 43052546224: CAPTURE, 43052546225: CAPTURE, 43052546226: CAPTURE, 43052546227: UNNUMBERED, 43052546228: CAPTURE, 43052546229: CAPTURE };
  const runs = Object.keys(failing).map((id) => failed(Number(id), { event: "push", branch: "main" }));
  const facts: HarvestSource["facts"] = async (run) => ({
    jobs: [{ name: "verify on Linux", conclusion: "failure", steps: 1, log: logOf("packages/shop", [failing[run.id]!]) }], reach: new Set(), passedSameHead: false,
  });
  const { library, flakes, written } = libraryOf([
    { id: "increment_372f2435eca0", fields: { arc: "arc_aaaaaaaaaaaa", status: "closed", title: "Flaky: desktop 2.9: capture settling browser launch times out", body: "Seen in CI run 43052546224, job 130633358246." } },
    { id: "increment_bbbbbbbbbbbb", fields: { arc: "arc_bbbbbbbbbbbb", status: "active", title: "Flaky: desktop 4.20: globe spin stalls", body: "CI run 43052546225; 2.9 failed beside it." } },
    { id: "increment_cccccccccccc", fields: { arc: "arc_cccccccccccc", status: "active", title: "Flaky: desktop 12.9 and 2.91 time out", body: "CI run 43052546225." } },
    { id: "increment_dddddddddddd", fields: { arc: "arc_dddddddddddd", status: "active", title: "Flaky: desktop 2.9 again", body: "CI run 430525462260." } },
    { id: "increment_eeeeeeeeeeee", fields: { arc: "arc_eeeeeeeeeeee", status: "active", title: `Flaky: "${UNNUMBERED}" in run 43052546227`, body: "" } },
    { id: "increment_ffffffffffff", fields: { arc: "arc_ffffffffffff", status: "closed", title: "Flaky: desktop 2.9 capture settling", body: "The settling waits.", remedies: ["friction_bbbbbbbbbbbb", "friction_aaaaaaaaaaaa"] } },
    { id: "increment_abababababab", fields: { arc: "arc_abababababab", status: "active", title: "Flaky: desktop 4.20 again", body: "Globe spin.", remedies: ["friction_cccccccccccc"] } },
  ], [], [], [
    { id: "friction_aaaaaaaaaaaa", fields: { title: "Capture settling timed out", evidence: "CI run 43052546228 (merge queue, verify on Linux 2/2)." } },
    { id: "friction_bbbbbbbbbbbb", fields: { title: "Capture settling timed out again", evidence: "CI run 430525462290, after run 143052546229." } },
    { id: "friction_cccccccccccc", fields: { title: "The globe spin stalled", evidence: "CI run 43052546229; 2.9 failed beside it." } },
  ]);
  const counts = await harvest({ library, source: { failedRuns: async () => runs, facts }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  assert.deepEqual(flakes.map(({ test, seen }) => ({ test, seen })), [
    { test: CAPTURE, seen: "run 43052546225" },
    { test: CAPTURE, seen: "run 43052546226" },
    { test: CAPTURE, seen: "run 43052546229" },
  ], "only the runs no earlier increment names with their test are parked: a test number in the body only, 12.9, 2.91, or run 430525462260 names neither, nor does a friction that increment does not remedy");
  const parked = `increment_${CAPTURE.length.toString(16).padStart(12, "0")}`;
  assert.deepEqual([...counts.investigations].sort(), ["increment_372f2435eca0", "increment_eeeeeeeeeeee", "increment_ffffffffffff", parked].sort(),
    "the earlier increment that names the test and the run, itself or in a friction it remedies, counts as that flake's investigation, landed or open");
  assert.equal(counts.flakes, 6, "every flake is still counted");
  assert.deepEqual(written, [], "nothing is written");
});

const TOTALS = "2.1 · totals add up";

function fixOf(id: string, fixesTest: string, outcome: { disposition: string; pr?: string }) {
  return { id, fields: { arc: "arc_aaaaaaaaaaaa", status: "closed", title: `The fix of ${id}`, body: "Flakes seen:", fixesTest, outcome: { date: "2026-11-15", note: "done", ...outcome } } };
}

function flakingRuns(logs: Record<number, string>) {
  const runs = Object.keys(logs).map((id) => failed(Number(id), { event: "push", branch: "main" }));
  const facts: HarvestSource["facts"] = async (run) => ({ jobs: [{ name: "verify on Linux", conclusion: "failure", steps: 1, log: logs[run.id]! }], reach: new Set(), passedSameHead: true });
  return { repository: REPO, failedRuns: async () => runs, facts };
}

function evidenceAdded(record: { fields: { body: string } }): string[] {
  assert.ok(record.fields.body.startsWith("Flakes seen:"), record.fields.body);
  return record.fields.body.slice("Flakes seen:".length).split("\n").filter((line) => line !== "").map((line) => /run \d+ at \w+ \(push\): .*the harvest read it as a flake/.exec(line)?.[0].replace(/: .*/, "") ?? line);
}

const seenAt = (run: number) => `run ${run} at a${run} (push)`;

test("1.10 · The harvest records a flake whose run lacks a landed fix for the same test on that landed increment, and opens no investigation", async () => {
  const PRICES = "2.3 · prices show";
  const DOOR = "packages/cli/src/front-door.test.ts";
  const workspace = "session-management/src/claims/workspace.test.ts";
  const setup = (title: string) => [`✖ ${title} (812ms)`, "  Error: gave up waiting", waitFrame("waitUntil", WAIT, "72:24"), waitFrame("async withWorld", workspace, "36:9"), waitFrame("async TestContext.<anonymous>", workspace, "599:9")];
  const source = flakingRuns({
    52423532101: logOf("packages/shop", [TOTALS]),
    52423532102: logOf("packages/shop", [TOTALS]),
    52423532103: logOf("packages/shop", [TOTALS]),
    52423532104: logOf("packages/shop", [PRICES]),
    52423532105: logOf("packages/cli", [DOOR]),
    52423532106: ["=== packages/session-management ===", ...setup("5.47 a first commit"), ...setup("5.48 a second commit"), "FAIL    packages/session-management"].map((line) => `2026-11-17T08:02:00Z ${line}`).join("\n"),
  });
  const older = fixOf("increment_111111111111", TOTALS, { disposition: "landed", pr: "#1500" });
  const newer = fixOf("increment_222222222222", TOTALS, { disposition: "landed", pr: "1984" });
  const door = fixOf("increment_333333333333", "packages\\cli\\src\\front-door.test.ts", { disposition: "landed", pr: "#2272" });
  const world = fixOf("increment_444444444444", `packages/${workspace} › withWorld`, { disposition: "landed", pr: "2301" });
  const withdrawn = fixOf("increment_555555555555", PRICES, { disposition: "withdrawn", pr: "2001" });
  const failedFix = fixOf("increment_666666666666", PRICES, { disposition: "failed", pr: "2002" });
  const unmerged = fixOf("increment_777777777777", PRICES, { disposition: "landed" });
  const another = fixOf("increment_888888888888", "2.3 · prices round", { disposition: "landed", pr: "2003" });
  another.fields.title = "2.3 rounds prices steadily";
  const untouched = [older, withdrawn, failedFix, unmerged, another];
  const { library, flakes, written } = libraryOf([older, newer, door, world, withdrawn, failedFix, unmerged, another]);
  const contains = async (run: FailedRun, pr: number) => pr === 1500 || (pr === 1984 && run.id === 52423532102);
  const ledger = memoryLedger();

  const counts = await harvest({ library, source: { ...source, contains }, ledger, watcher: watcherOf(), now: NOW });

  assert.deepEqual(flakes.map(({ test, seen }) => ({ test, seen })), [{ test: TOTALS, seen: "run 52423532102" }, { test: PRICES, seen: "run 52423532104" }],
    "only the run that contains the fix, and the test no landed pull request fixes, go to an investigation");
  assert.deepEqual(evidenceAdded(newer), [seenAt(52423532101), seenAt(52423532103)], "each run lacking the fix is added to the landed increment");
  assert.deepEqual(evidenceAdded(door), [seenAt(52423532105)], "a file's fix is matched with slashes either way");
  assert.deepEqual(evidenceAdded(world), [seenAt(52423532106)], "a fixture's fix is matched by the fixture, and one run is added once however many titles failed in it");
  for (const one of untouched) assert.deepEqual(evidenceAdded(one), [], one.id);
  const parked = (test: string) => `increment_${test.length.toString(16).padStart(12, "0")}`;
  const investigations = [newer.id, door.id, world.id, parked(TOTALS), parked(PRICES)].sort();
  assert.deepEqual([...counts.investigations].sort(), investigations, "the landed increment counts as the flake's investigation");
  assert.equal(counts.flakes, 7, "every flake is counted");
  assert.deepEqual([...ledger.rows.values()], ["flake", "flake", "flake", "flake", "flake", "flake"]);
  assert.deepEqual(written, []);

  const stored = [newer, door, world].map(({ fields }) => fields.body);
  const again = await harvest({ library, source: { ...source, contains }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  assert.deepEqual([newer, door, world].map(({ fields }) => fields.body), stored, "a run the body already names is not added again");
  assert.deepEqual([...again.investigations].sort(), investigations);
});

test("1.10 · A run whose landed fix GitHub cannot be asked about is left unread, nothing of it routed, its real failure included, and routed by the next harvest", async () => {
  const CHECKOUT = "2.2 · checkout";
  const REFUNDS = "2.5 · refunds";
  const runs = flakingRuns({ 52423532201: `${logOf("packages/shop", [REFUNDS])}\n${logOf("packages/web", [CHECKOUT, TOTALS])}`, 52423532202: logOf("packages/shop", ["2.3 · prices show"]) });
  const facts: HarvestSource["facts"] = async (run) => {
    const read = await runs.facts(run);
    return run.id === 52423532201 ? { ...read, reach: new Set(["packages/shop"]), passedSameHead: false, laterGreen: { head: "f".repeat(40), reaches: (unit) => unit === "packages/shop" } } : read;
  };
  const source = { ...runs, facts };
  const fix = fixOf("increment_222222222222", TOTALS, { disposition: "landed", pr: "1984" });
  const { library, flakes, written } = libraryOf([fix]);
  const ledger = memoryLedger();
  let down = true;
  const contains = async () => {
    if (down) throw new Error("gh: Server Error (HTTP 502)");
    return false;
  };
  const routed = () => flakes.map(({ test, seen }) => ({ test, seen }));
  const escapes = () => written.map(({ kind, fields }) => [kind, fields.instance.run, fields.instance.test]);

  const first = await harvest({ library, source: { ...source, contains }, ledger, watcher: watcherOf(), now: NOW });

  assert.deepEqual(routed(), [{ test: "2.3 · prices show", seen: "run 52423532202" }], "neither test of the unread run is routed, not even the one with no fix");
  assert.deepEqual(evidenceAdded(fix), []);
  assert.deepEqual([...ledger.rows.keys()], [52423532202]);
  assert.deepEqual({ unread: first.unread, flakes: first.flakes, real: first.real }, { unread: 1, flakes: 1, real: 0 });
  assert.deepEqual(written, [], "nor is the unread run's real failure recorded");

  down = false;
  const second = await harvest({ library, source: { ...source, contains }, ledger, watcher: watcherOf(), now: NOW });

  assert.deepEqual(routed().slice(1), [{ test: CHECKOUT, seen: "run 52423532201" }]);
  assert.deepEqual(evidenceAdded(fix), [seenAt(52423532201)]);
  assert.deepEqual({ unread: second.unread, flakes: second.flakes, real: second.real }, { unread: 0, flakes: 2, real: 1 });
  assert.deepEqual(escapes(), [["escape", 52423532201, REFUNDS]]);
});

test("1.10 · Only a pull request of the harvested repository is a landed fix, recorded as an address, owner/name#N or a number from after the repository cut-over", async () => {
  const cutover = { at: "2026-11-10T09:00:00Z", repository: REPO, before: `${REPO}-history` };
  const cases = [
    { test: "an address of this repository", pr: "https://github.com/acme/shop/pull/2101", date: "2026-11-15", fix: 2101 },
    { test: "this repository named", pr: "acme/shop#2102", date: "2026-11-15", fix: 2102 },
    { test: "a number from after the cut-over", pr: "#2103", date: "2026-11-15", fix: 2103 },
    { test: "an address of another repository", pr: "https://github.com/acme/other/pull/2104", date: "2026-11-15" },
    { test: "another repository named", pr: "acme/other#2105", date: "2026-11-15" },
    { test: "the history repository named", pr: "acme/shop-history#2106", date: "2026-11-15" },
    { test: "a number from before the cut-over", pr: "2107", date: "2026-11-05" },
  ];
  const source = flakingRuns(Object.fromEntries(cases.map(({ test }, at) => [52423532301 + at, logOf("packages/shop", [test])])));
  const harvested = async (from: HarvestSource) => {
    const fixes = cases.map(({ test, pr, date }, at) => {
      const fix = fixOf(`increment_a0000000000${at}`, test, { disposition: "landed", pr });
      fix.fields.outcome.date = date;
      return fix;
    });
    const { library, flakes } = libraryOf(fixes, [], [], [], cutover);
    const asked: number[] = [];
    const contains = async (_run: FailedRun, pr: number) => (asked.push(pr), false);
    await harvest({ library, source: { ...from, contains }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });
    return { asked: asked.sort((a, b) => a - b), investigated: flakes.map(({ test }) => test), recorded: cases.filter((_, at) => evidenceAdded(fixes[at]!).length === 1).map(({ test }) => test) };
  };

  assert.deepEqual(await harvested(source), {
    asked: cases.flatMap(({ fix }) => fix ?? []),
    investigated: cases.filter(({ fix }) => fix === undefined).map(({ test }) => test),
    recorded: cases.filter(({ fix }) => fix !== undefined).map(({ test }) => test),
  });
});

test("1.10 · A source that names no repository has no landed fixes, and the GitHub source names the repository it reads", async () => {
  const source = flakingRuns({ 52423532401: logOf("packages/shop", [TOTALS]) });
  const fix = fixOf("increment_222222222222", TOTALS, { disposition: "landed", pr: "https://github.com/acme/shop/pull/1984" });
  const bare = fixOf("increment_333333333333", TOTALS, { disposition: "landed", pr: "#2272" });
  const { library, flakes } = libraryOf([fix, bare]);
  const asked: number[] = [];
  const contains = async (_run: FailedRun, pr: number) => (asked.push(pr), false);

  await harvest({ library, source: { failedRuns: source.failedRuns, facts: source.facts, contains }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  assert.deepEqual({ asked, investigated: flakes.map(({ test }) => test), added: [fix, bare].flatMap(evidenceAdded) }, { asked: [], investigated: [TOTALS], added: [] });
  assert.equal(gitHubSource(gitHub({}), REPO, watcherOf(), scope).repository, REPO);
});

test("1.10 · A run read from GitHub contains a landed fix when its commit holds the merge commit, when it is a pull request run created after the merge, or when GitHub no longer has either; any other GitHub error is thrown", async () => {
  const merge = "c".repeat(40);
  const pull = { merged: true, merge_commit_sha: merge, merged_at: "2026-11-15T12:00:00Z" };
  const before = "2026-11-15T11:59:00Z";
  const cases = [
    { run: failed(1, { event: "push" }), status: "ahead", contains: true },
    { run: failed(2, { event: "push" }), status: "identical", contains: true },
    { run: failed(3, { event: "push" }), status: "behind", contains: false },
    { run: failed(4, { event: "push" }), status: "diverged", contains: false },
    { run: failed(5, { createdAt: "2026-11-15T12:01:00Z" }), status: "diverged", contains: true },
    { run: failed(6, { createdAt: before }), status: "diverged", contains: false },
    { run: failed(7, { createdAt: before }), status: "ahead", contains: true },
    { run: failed(8, { event: "merge_group" }), status: "diverged", contains: false },
  ];
  const routes = {
    [`${API}/pulls/1984`]: pull,
    ...Object.fromEntries(cases.map(({ run, status }) => [`${API}/compare/${merge}...${run.head}`, { status }])),
  };
  const gone = failed(9, { event: "push" });
  const limited = failed(10, { event: "push" });
  const failures: Record<string, Error> = {
    [`${API}/pulls/404`]: Object.assign(new Error("Command failed"), { stderr: "gh: Not Found (HTTP 404)" }),
    [`${API}/pulls/502`]: new Error("gh: Server Error (HTTP 502)"),
    [`${API}/compare/${merge}...${gone.head}`]: new Error("gh: Gone (HTTP 410)"),
    [`${API}/compare/${merge}...${limited.head}`]: new Error("gh: API rate limit exceeded (HTTP 403)"),
  };
  const base = gitHub(routes);
  const source = gitHubSource({ json: async (route) => { if (route in failures) throw failures[route]!; return base.json(route); }, text: base.text }, REPO, watcherOf(), scope);
  assert.ok(source.contains, "the GitHub source says whether a run contains a pull request's fix");

  const read: { id: number; contains: boolean }[] = [];
  for (const { run } of cases) read.push({ id: run.id, contains: await source.contains(run, 1984) });

  assert.deepEqual(read, cases.map(({ run, contains }) => ({ id: run.id, contains })));
  assert.equal(await source.contains(cases[2]!.run, 404), true, "a pull request GitHub no longer has");
  assert.equal(await source.contains(gone, 1984), true, "a commit GitHub no longer has");
  await assert.rejects(source.contains(limited, 1984), /rate limit/);
  await assert.rejects(source.contains(cases[2]!.run, 502), /HTTP 502/);
});

test("1.6 · The harvest reads a failed run's facts when one failed job's log GitHub no longer has (HTTP 404 in its stderr, HTTP 410 in its message): that job's log reads empty and the other failed job's log is still read; a log read failing with a rate limit or a reset still rejects facts with that error", async () => {
  const run = failed(51, { event: "push", branch: "main" });
  const windowsLog = logOf("packages/shop", ["2.1 · totals add up"]);
  const reading = (gone: number, failure: Error) => {
    const base = gitHub({
      [`${API}/actions/runs/51/attempts/1/jobs?per_page=100`]: { jobs: [
        { id: gone, name: "verify on Linux", conclusion: "failure", steps: [{}] },
        { id: 511, name: "verify on Windows", conclusion: "timed_out", steps: [{}, {}] },
        { id: 512, name: "verify", conclusion: "success", steps: [{}] },
      ] },
      [`${API}/actions/jobs/511/logs`]: windowsLog,
      [`${API}/actions/runs?head_sha=${run.head}&status=success&per_page=100&page=1`]: { workflow_runs: [] },
    });
    const github: GitHub = { json: base.json, text: async (route) => { if (route === `${API}/actions/jobs/${gone}/logs`) throw failure; return base.text(route); } };
    return gitHubSource(github, REPO, watcher, scope).facts(run);
  };
  const watcher = watcherOf();
  const expected = [
    { name: "verify on Linux", conclusion: "failure", steps: 1, log: "" },
    { name: "verify on Windows", conclusion: "timed_out", steps: 2, log: windowsLog },
    { name: "verify", conclusion: "success", steps: 1, log: "" },
  ];

  const missing = await reading(510, Object.assign(new Error("Command failed: gh api"), { stderr: `gh: Not Found (HTTP 404)` }));
  assert.deepEqual(missing.jobs, expected, "a log GitHub says is not found reads empty, and the other failed job's log is still read");
  const expired = await reading(510, new Error(`gh api ${API}/actions/jobs/510/logs: HTTP 410: Gone`));
  assert.deepEqual(expired.jobs, expected, "a log GitHub says is gone reads empty too");

  const limited = Object.assign(new Error("Command failed: gh api"), { stderr: "gh: API rate limit exceeded (HTTP 403)" });
  await assert.rejects(reading(510, limited), (error) => error === limited, "a rate-limited log read is no missing log");
  const reset = new Error(`gh api ${API}/actions/jobs/4104/logs: connection reset`);
  await assert.rejects(reading(4104, reset), (error) => error === reset, "a job id holding 410 or 404 is no HTTP status");
});


const SHAPE_A = "5.47 a worktree git makes its first commit on a fresh bare origin";
const SHAPE_B = "3.14 · `library edit … --increment <increment>` records the increment";
const SHAPE_B_OTHER = "4.2 · the front door answers a question from a fresh world";
const SHAPE_C = "3.15 · `library edit … --increment <increment>` refuses a missing increment";

test("1.8 · The harvest sends a flaky test that failed inside a shared fixture's setup, before its body ran, to one investigation of that fixture, however many test titles it fails under", async () => {
  const frame = (name: string, file: string, at: string) => `      at ${name} (D:\\a\\storytree\\storytree\\packages\\${file.split("/").join("\\")}:${at})`;
  const folders = "project-and-caller/src/testing/folders.ts";
  const workspace = "session-management/src/claims/workspace.test.ts";
  const fixture = "cli/src/testing/cli.ts";
  const icacls = ["  Error: icacls.exe D:\\a\\_temp\\pgdata.auth /setowner failed: spawnSync icacls.exe ETIMEDOUT", frame("run", fixture, "49:60"), frame("privatePath", fixture, "54:3"), frame("placeTestServer", fixture, "29:3"), frame("inWorld", fixture, "151:5")];
  const runner = "      at async Test.run (node:internal/test_runner/test:1409:7)";
  const failures = (unit: string, some: readonly [string, string, readonly string[]][]) => [`=== ${unit} ===`, ...some.flatMap(([title, ms, stack]) => [`✖ ${title} (${ms}ms)`, ...stack]), `FAIL    ${unit}`].map((line) => `2026-12-03T10:57:37.0998338Z ${line}`).join("\n");
  const logs: Record<number, string> = {
    47089609507: failures("packages/session-management", [[SHAPE_A, "2201.4186", [
      "  Error: Command failed: git init --bare -b main D:\\a\\_temp\\origin.git", frame("execFileSync", folders, "979:15"), frame("git", folders, "20:10"),
      frame("<anonymous>", workspace, "40:5"), frame("withTempDir", folders, "11:18"), frame("withWorld", workspace, "36:9"), frame("TestContext.<anonymous>", workspace, "599:9"), "      at Test.runInAsyncScope (node:async_hooks:227:14) {", "    status: 1,", "  }",
    ]]]),
    47357365019: failures("packages/cli", [
      [SHAPE_B, "812", [...icacls, frame("async TestContext.<anonymous>", "cli/src/library-writes.test.ts", "197:3"), runner]],
      [SHAPE_B_OTHER, "790.5512", [...icacls, frame("async TestContext.<anonymous>", "cli/src/front-door.test.ts", "88:3"), runner]],
    ]),
    47357365020: failures("packages/cli", [[SHAPE_C, "301", [
      "  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal", frame("<anonymous>", "cli/src/library-writes.test.ts", "205:7"), frame("async inWorld", fixture, "157:5"), frame("async TestContext.<anonymous>", "cli/src/library-writes.test.ts", "197:3"), runner,
    ]]]),
  };
  const runs = Object.keys(logs).map((id) => failed(Number(id), { event: "push", branch: "main" }));
  const facts: HarvestSource["facts"] = async (run) => ({
    jobs: [{ name: "verify on Windows", conclusion: "failure", steps: 2, log: logs[run.id]! }], reach: new Set(), passedSameHead: true,
  });
  const base = watcherOf();
  const watcher = watcherOf({ readFailures: (read, reach) => base.readFailures(read.map((one) => ({ ...one, jobs: one.jobs.map((job) => ({ ...job, log: job.log.replaceAll(/\.\d{4}ms\)/g, "ms)") })) })), reach) });
  const { library, flakes } = libraryOf();

  const counts = await harvest({ library, source: { failedRuns: async () => runs, facts }, ledger: memoryLedger(), watcher, now: NOW });

  assert.deepEqual(flakes.map(({ test, of, seen }) => ({ test, of, seen })), [
    { test: "packages/session-management/src/claims/workspace.test.ts › withWorld", of: "packages/session-management", seen: "run 47089609507" },
    { test: "packages/cli/src/testing/cli.ts › inWorld", of: "packages/cli", seen: "run 47357365019" },
    { test: "packages/cli/src/testing/cli.ts › inWorld", of: "packages/cli", seen: "run 47357365019" },
    { test: SHAPE_C, of: "packages/cli", seen: "run 47357365020" },
  ], "a failure thrown in the fixture's own work is keyed by the fixture frame, whichever test it surfaced under, and one thrown in the body's callback keeps its title");
  assert.deepEqual(flakes.map(({ evidence }, at) => String(evidence).includes([SHAPE_A, SHAPE_B, SHAPE_B_OTHER, SHAPE_C][at]!)), [true, true, true, true], "each flake's evidence names the test title it surfaced under");
  assert.equal(counts.flakes, 4);
});

test("1.8 · A flaky test that failed inside a factory plugin's fixture is sent to that fixture's investigation, under factory/plugins/<name> as its unit", async () => {
  const frame = (name: string, file: string, at: string) => `      at ${name} (D:\\a\\storytree\\storytree\\factory\\plugins\\voice\\src\\${file}:${at})`;
  const title = "2.1 · the read tools answer";
  const log = [
    "=== factory/plugins/voice ===",
    `✖ ${title} (812ms)`,
    "  Error: spawnSync git ETIMEDOUT",
    frame("inVoice", "testing\\world.ts", "49:60"),
    frame("async TestContext.<anonymous>", "tools.test.ts", "197:3"),
    "FAIL    factory/plugins/voice",
  ].map((line) => `2026-12-03T10:57:37.0998338Z ${line}`).join("\n");
  const run = failed(47357365021, { event: "push", branch: "main" });
  const facts: HarvestSource["facts"] = async () => ({ jobs: [{ name: "verify on Windows", conclusion: "failure", steps: 2, log }], reach: new Set(), passedSameHead: true });
  const { library, flakes } = libraryOf();

  await harvest({ library, source: { failedRuns: async () => [run], facts }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  assert.deepEqual(flakes.map(({ test, of }) => ({ test, of })), [{ test: "factory/plugins/voice/src/testing/world.ts › inVoice", of: "factory/plugins/voice" }]);
});

const waitFrame = (name: string, file: string, at: string) => `      at ${name} (D:\\a\\storytree\\storytree\\packages\\${file.split("/").join("\\")}:${at})`;
const WAIT = "test-waits/src/wait.ts";

async function flakesOfWindowsRun(failing: readonly [string, readonly string[]][]) {
  const log = [
    "=== packages/base-dev-loop ===",
    ...failing.flatMap(([title, stack]) => [`✖ ${title} (812ms)`, "  Error: gave up waiting for the folder to go after 30.0 s", ...stack]),
    "FAIL    packages/base-dev-loop",
  ].map((line) => `2026-12-27T10:57:37.0998338Z ${line}`).join("\n");
  const run = failed(51681792929, { event: "push", branch: "main" });
  const facts: HarvestSource["facts"] = async () => ({ jobs: [{ name: "verify on Windows", conclusion: "failure", steps: 2, log }], reach: new Set(), passedSameHead: true });
  const { library, flakes } = libraryOf();

  await harvest({ library, source: { failedRuns: async () => [run], facts }, ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  return flakes.map(({ test, of }) => ({ test, of }));
}

test("1.8 · A flaky test that failed in a @storytree/test-waits helper its own body called keeps its test title", async () => {
  const body = waitFrame("async TestContext.<anonymous>", "base-dev-loop/src/test-leftovers.test.mjs", "209:3");
  const waited = "4.21 · a test's leftovers are removed";
  const quiet = "4.22 · nothing is left running";

  const flakes = await flakesOfWindowsRun([
    [waited, [waitFrame("waitUntil", WAIT, "72:24"), body]],
    [quiet, [waitFrame("quietFor", WAIT, "87:30"), body]],
  ]);

  assert.deepEqual(flakes, [{ test: waited, of: "packages/base-dev-loop" }, { test: quiet, of: "packages/base-dev-loop" }]);
});

test("1.8 · A flaky test whose wait gave up inside withWorld, before its body ran, is sent to withWorld's investigation", async () => {
  const workspace = "session-management/src/claims/workspace.test.ts";

  const flakes = await flakesOfWindowsRun([
    ["5.47 a worktree git makes its first commit", [waitFrame("waitUntil", WAIT, "72:24"), waitFrame("async withWorld", workspace, "36:9"), waitFrame("async TestContext.<anonymous>", workspace, "599:9")]],
  ]);

  assert.deepEqual(flakes, [{ test: "packages/session-management/src/claims/workspace.test.ts › withWorld", of: "packages/session-management" }]);
});

test("1.9 · The harvest's evidence for a flaky test that failed on a lost Postgres connection names the run's test-postgres-log artifact and says the test may be the victim, and a flake that failed another way in the same log gets no such pointer", async () => {
  const SWEEP = "4.36 a folder under .claude/worktrees that git no longer lists goes once idle if git has all its content";
  const ASSERTED = "4.37 the sweep keeps a folder holding work git does not have";
  const FAILURE = "4.38 the sweep names each folder it removed";
  const TERMINATED = "4.39 the sweep waits for a claim being taken";
  const CLOSED = "4.40 the sweep drops the database of a folder it removed";
  const UNEXPECTED = "4.41 the sweep releases a lapsed claim";
  const LAST = "4.42 the sweep reports what it kept";
  const store = "D:\\a\\storytree\\storytree\\node_modules\\.pnpm";
  const pooled = `      at ${store}\\pg-pool@3.14.0_pg@8.23.0\\node_modules\\pg-pool\\index.js:45:11`;
  const ticks = "      at process.processTicksAndRejections (node:internal/process/task_queues:104:5)";
  const opening = "      at async ServerConnection.#databaseExists (D:\\a\\storytree\\storytree\\packages\\library\\src\\project\\open\\storytree.ts:346:13) {";
  const fatal = (message: string, code: string) => [`  error: ${message}`, pooled, ticks, opening, "    length: 176,", "    severity: 'FATAL',", `    code: '${code}',`, "  }"];
  const asserted = ["  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:", "  ", "  false !== true", "  ", "      at TestContext.<anonymous> (D:\\a\\storytree\\storytree\\packages\\session-management\\src\\claims\\sweep.test.ts:88:10)", ticks];
  const stamped = (lines: readonly string[], at = "2026-12-22T07:11:40.4512093Z") => lines.map((line) => `${at} ${line}`);
  const log = [
    ...stamped(["=== packages/session-management ==="]),
    ...stamped([`✖ ${SWEEP} (26.2788ms)`, ...fatal("the database system is not yet accepting connections", "57P03"), "    detail: 'Consistent recovery state has not been yet reached.',"]),
    ...stamped([`✖ ${ASSERTED} (31.0042ms)`, ...asserted], "2026-12-22T07:11:41.0800657Z"),
    ...stamped([`✖ ${FAILURE} (19.5530ms)`, ...fatal("connection failure", "08006")]),
    ...stamped([`✖ ${TERMINATED} (44.1187ms)`, ...fatal("terminating connection due to administrator command", "57P01")]),
    ...stamped([`✖ ${CLOSED} (102.6034ms)`, "  Error: Command failed: psql -c DROP DATABASE sweep", "  server closed the connection unexpectedly", "  \tThis probably means the server terminated abnormally", ticks]),
    ...stamped([`✖ ${UNEXPECTED} (57.9001ms)`, "  Error: Connection terminated unexpectedly", `      at Connection.<anonymous> (${store}\\pg@8.23.0\\node_modules\\pg\\lib\\client.js:192:73)`, ticks]),
    ...stamped([`✖ ${LAST} (8.2210ms)`, ...asserted, "FAIL    packages/session-management", "  error: Connection terminated unexpectedly", "    code: '57P03',"]),
  ].join("\r\n");
  const run = failed(50580448805, { event: "push", branch: "main" });
  const facts: HarvestSource["facts"] = async () => ({ jobs: [{ name: "verify on Windows 2/2", conclusion: "failure", steps: 2, log }], reach: new Set(), passedSameHead: true });
  const base = watcherOf();
  const watcher = watcherOf({ readFailures: (read, reach) => base.readFailures(read.map((one) => ({ ...one, jobs: one.jobs.map((job) => ({ ...job, log: job.log.replaceAll(/\.\d{4}ms\)/g, "ms)").replaceAll("\r", "") })) })), reach) });
  const { library, flakes } = libraryOf();

  await harvest({ library, source: { failedRuns: async () => [run], facts }, ledger: memoryLedger(), watcher, now: NOW });

  const pointed = (test: string) => ({ test, namesRun: true, namesLog: true, saysVictim: true });
  const unpointed = (test: string) => ({ test, namesRun: true, namesLog: false, saysVictim: false });
  assert.deepEqual(flakes.map(({ test, evidence }) => ({
    test,
    namesRun: String(evidence).includes("run 50580448805"),
    namesLog: String(evidence).includes("test-postgres-log"),
    saysVictim: /\bvictim\b/i.test(String(evidence)),
  })), [pointed(SWEEP), unpointed(ASSERTED), pointed(FAILURE), pointed(TERMINATED), pointed(CLOSED), pointed(UNEXPECTED), unpointed(LAST)],
  flakes.map(({ test, evidence }) => `${String(test)} :: ${String(evidence)}`).join("\n"));
});

const OXLINT = "packages/repo-checks/src/oxlint.test.mjs";
const FRONT_DOOR = "packages/cli/src/front-door.test.ts";

function rescue(at: string, file: string, what: string, prefix = ""): string {
  return `${at} ${prefix}storytree test retry · ${file} · ${what} · retry 1 of 1 after 1250 ms · git fetch --prune origin timed out after 60000 ms`;
}

function greenApi(run: FailedRun) {
  return { id: run.id, run_attempt: run.attempt, name: run.workflow, event: run.event, head_sha: run.head, head_branch: run.branch, conclusion: run.conclusion, created_at: run.createdAt, pull_requests: run.pr === undefined ? [] : [{ number: run.pr }] };
}

function greenRoutes(runs: readonly FailedRun[], jobs: Record<number, { id: number; name: string; conclusion: string; log?: string }[]>) {
  return {
    [`${API}/actions/runs?status=failure&created=>=2026-11-10&per_page=100&page=1`]: { workflow_runs: [] },
    [`${API}/actions/runs?status=timed_out&created=>=2026-11-10&per_page=100&page=1`]: { workflow_runs: [] },
    [`${API}/actions/runs?status=success&created=>=2026-11-10&per_page=100&page=1`]: { workflow_runs: runs.map(greenApi) },
    ...Object.fromEntries(Object.entries(jobs).flatMap(([id, some]) => [
      [`${API}/actions/runs/${id}/attempts/1/jobs?per_page=100`, { jobs: some.map(({ log, ...job }) => ({ ...job, steps: [{}] })) }],
      ...some.filter(({ log }) => log !== undefined).map(({ id: job, log }) => [`${API}/actions/jobs/${job}/logs`, log]),
    ])),
  };
}

const green = (id: number, createdAt: string, fields: Partial<FailedRun> = {}) => failed(id, { conclusion: "success", createdAt, ...fields });

test("1.7 · The harvest tallies each test's retry rescues in the green runs of a finished day as one investigation entry for that test and day, counting only the shared retry marker, skipping the current day and skipped jobs, and reading a harvested run's logs once", async () => {
  const runs = [
    green(81, "2026-11-16T08:00:00Z", { event: "merge_group", branch: "gh-readonly-queue/main/pr-407-cafe" }),
    green(82, "2026-11-16T20:00:00Z", { pr: 408 }),
    green(83, "2026-11-15T08:00:00Z"),
    green(84, "2026-11-17T08:00:00Z"),
  ];
  const github = gitHub(greenRoutes(runs, {
    81: [
      { id: 810, name: "verify on Linux", conclusion: "success", log: [rescue("2026-11-16T08:01:00Z", OXLINT, "git setup", "# "), rescue("2026-11-16T08:02:00Z", OXLINT, "git setup"), "2026-11-16T08:02:30Z oxlint.test.mjs git setup retried: git fetch --prune origin timed out after 60000 ms", rescue("2026-11-16T08:03:00Z", FRONT_DOOR, "wait for port", "# ")].join("\n") },
      { id: 811, name: "verify on Windows", conclusion: "success", log: rescue("2026-11-16T08:04:00Z", OXLINT, "git setup", "# ") },
      { id: 812, name: "not run", conclusion: "skipped" },
    ],
    82: [{ id: 820, name: "verify on Linux", conclusion: "success", log: rescue("2026-11-16T20:01:00Z", OXLINT, "git setup", "# ") }],
    83: [{ id: 830, name: "verify on Linux", conclusion: "success", log: ["2026-11-15T08:02:00Z oxlint.test.mjs git setup retried: git fetch timed out after 60000 ms", "2026-11-15T08:03:00Z storytree test retry: no file, no what", "2026-11-15T08:04:00Z # retry 1 of 1 after 5 ms"].join("\n") }],
  }));
  const source = gitHubSource(github, REPO, watcherOf(), scope);
  const ledger = memoryLedger();
  const { library, flakes, written } = libraryOf();

  const first = await harvest({ library, source, ledger, watcher: watcherOf(), now: NOW });

  const calls = flakes.map(({ test, of, by, seen, evidence }) => ({ test, of, by, seen, evidence })).sort((a, b) => String(a.test).localeCompare(String(b.test)));
  const entry = (test: string, of: string, text: string) => ({ test, of, by: "storytree redblue ci", seen: text, evidence: text });
  assert.deepEqual(calls, [
    entry(FRONT_DOOR, "packages/cli", "2026-11-16: 1 retry rescue in green runs (runs 81)"),
    entry(OXLINT, "packages/repo-checks", "2026-11-16: 4 retry rescues in green runs (runs 81, 82)"),
  ], "one entry per test for the day, with the day's count and the runs it came from, never one per rescue; a run whose only lines are not the marker adds nothing");
  assert.deepEqual([...first.investigations].sort(), ["increment_000000000023", "increment_000000000028"], "the investigation each tallied test was entered under is returned");
  assert.deepEqual(written, [], "a green run is no failure or escape");
  assert.deepEqual([...ledger.rows.keys()].sort(), [81, 82, 83], "the runs of the finished days are harvested, the current day's run is not");
  assert.equal(first.unread, 0);
  const asked = (id: number) => github.asked.filter((route) => route.includes(`/runs/${id}/`) || route.includes(`/jobs/${id}`));
  assert.deepEqual(asked(84), [], "a run of the current day is not read");
  assert.equal(github.asked.includes(`${API}/actions/jobs/812/logs`), false, "a skipped job's log is never read");

  const reads = github.asked.length;
  await harvest({ library, source, ledger, watcher: watcherOf(), now: NOW });
  assert.equal(flakes.length, 2, "harvesting again adds no entry");
  assert.deepEqual(github.asked.slice(reads).filter((route) => route.includes("/attempts/") || route.includes("/jobs/")), [], "a harvested run's jobs are not read again");
});

test("1.7 · A retry rescue in a factory plugin's test file is entered under that plugin's folder, factory/plugins/<name>, as its unit", async () => {
  const file = "factory/plugins/voice/src/listen.test.ts";
  const github = gitHub(greenRoutes([green(88, "2026-11-16T08:00:00Z")], {
    88: [{ id: 880, name: "verify on Linux", conclusion: "success", log: rescue("2026-11-16T08:01:00Z", file, "wait for port", "# ") }],
  }));
  const { library, flakes } = libraryOf();

  await harvest({ library, source: gitHubSource(github, REPO, watcherOf(), scope), ledger: memoryLedger(), watcher: watcherOf(), now: NOW });

  assert.deepEqual(flakes.map(({ test, of }) => ({ test, of })), [{ test: file, of: "factory/plugins/voice" }]);
});

test("1.7 · A day holding a green run whose log GitHub could not read is left whole, none of its runs harvested and no entry made, then tallied once on the next harvest", async () => {
  const runs = [
    green(85, "2026-11-14T08:00:00Z"),
    green(86, "2026-11-14T09:00:00Z"),
    green(87, "2026-11-13T08:00:00Z"),
  ];
  const base = gitHub(greenRoutes(runs, {
    85: [{ id: 850, name: "verify on Linux", conclusion: "success", log: rescue("2026-11-14T08:01:00Z", OXLINT, "git setup", "# ") }],
    86: [{ id: 860, name: "verify on Linux", conclusion: "success", log: rescue("2026-11-14T09:01:00Z", OXLINT, "git setup", "# ") }],
    87: [{ id: 870, name: "verify on Linux", conclusion: "success", log: rescue("2026-11-13T08:01:00Z", OXLINT, "git setup", "# ") }],
  }));
  let reset = true;
  const github: GitHub & { asked: string[] } = {
    asked: base.asked,
    json: base.json,
    text: async (route) => {
      if (route === `${API}/actions/jobs/860/logs` && reset) {
        reset = false;
        throw new Error("connection reset");
      }
      return base.text(route);
    },
  };
  const source = gitHubSource(github, REPO, watcherOf(), scope);
  const ledger = memoryLedger();
  const { library, flakes, written } = libraryOf();
  const entry = (text: string) => ({ test: OXLINT, of: "packages/repo-checks", by: "storytree redblue ci", seen: text, evidence: text });
  const called = () => flakes.map(({ test, of, by, seen, evidence }) => ({ test, of, by, seen, evidence }));

  await harvest({ library, source, ledger, watcher: watcherOf(), now: NOW });
  assert.deepEqual(called(), [entry("2026-11-13: 1 retry rescue in green runs (runs 87)")], "the day whose log could not be read makes no entry yet");
  assert.deepEqual([...ledger.rows.keys()], [87], "none of that day's runs is harvested, though one of them was read");

  await harvest({ library, source, ledger, watcher: watcherOf(), now: NOW });
  assert.deepEqual(called(), [entry("2026-11-13: 1 retry rescue in green runs (runs 87)"), entry("2026-11-14: 2 retry rescues in green runs (runs 85, 86)")], "read whole, the day is tallied once, both runs together");
  assert.deepEqual([...ledger.rows.keys()].sort(), [85, 86, 87]);
  assert.deepEqual(written, [], "nothing is recorded as a failure or an escape");
  assert.equal(base.asked.filter((route) => route === `${API}/actions/runs/87/attempts/1/jobs?per_page=100`).length, 1, "the harvested run's jobs are read once");
});
