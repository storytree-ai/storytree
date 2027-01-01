import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { contractHealth } from "@storytree/contract-health";
import type { Library } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import { projectFolder, shopGitHub, shopLibrary, type ShopRun } from "../../testing/shop.js";
import { gitIn, type Git, type GitHub } from "./read-ci.js";

type Entry = { name: string; folder: string; identity: string };

type Pass = { projects: Entry[]; open: (name: string) => Promise<Library>; state: string; log: (line: string) => void; github?: GitHub; git?: (folder: string) => Git; now: () => Date };

async function pass(options: Pass): Promise<void> {
  const { readProjectsCi } = await import("./projects-ci.js");
  await readProjectsCi(options);
}

const NOW = new Date("2026-06-15T12:00:00Z");

const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

const NOT_READ = /\b(not|never)\b[^.:;,]*\bread\b[^.:;,]*\bCI\b|\bCI\b[^.:;,]*\b(not|never)\b[^.:;,]*\bread\b|\bno\b[^.:;,]*\bruns?\b[^.:;,]*\bread\b/i;
const NO_TEST = /\bno\b[^.:;,]*\btests?\b[^.:;,]*\bmatch/i;
const NO_PART = /\bno\b[^.:;,]*\b(part|capability)\b[^.:;,]*\b(finished|green|healthy|complete|passing)/i;

const LINKS = {
  "CI not read": { says: NOT_READ, not: [NO_TEST] },
  "no test matched": { says: NO_TEST, not: [NOT_READ] },
  "no part finished": { says: NO_PART, not: [NOT_READ, NO_TEST] },
};

function stateFile(t: TestContext): string {
  const folder = mkdtempSync(path.join(tmpdir(), "no-green-"));
  t.after(() => removeTemp(folder));
  return path.join(folder, "project-ci.json");
}

function forgetAllButTheRunsRead(state: string): void {
  for (const file of readdirSync(path.dirname(state))) if (file !== path.basename(state)) rmSync(path.join(path.dirname(state), file), { recursive: true });
}

async function shopProject(t: TestContext, { titles, repository = "acme/shop", wired = true, before }: { titles?: readonly string[]; repository?: string; wired?: boolean; before?: (route: string) => Promise<void> } = {}) {
  const shop = await shopLibrary(t, titles);
  const { folder, commit } = projectFolder(t, repository);
  const github = shopGitHub(commit, { repository, wired, ...(before === undefined ? {} : { before }) });
  const entry = { name: shop.project, folder, identity: `db.local:5432/${shop.project}#16384` };
  return { ...shop, name: shop.project, repository, github, entry };
}

type Shop = Awaited<ReturnType<typeof shopProject>>;

function opening(shops: readonly Shop[], libraries: Record<string, Library> = {}): (name: string) => Promise<Library> {
  return async (name) => {
    const library = libraries[name] ?? shops.find((shop) => shop.name === name)?.library;
    assert.ok(library !== undefined, `no library for ${name}`);
    return library;
  };
}

function several(shops: readonly Shop[]): GitHub {
  const of = (route: string) => shops.find(({ repository }) => route.split("?")[0]!.split("/").slice(1, 3).join("/") === repository)!.github;
  return { json: (route) => of(route).json(route), text: (route) => of(route).text(route) };
}

function runs(shop: Shop, newest: Partial<ShopRun>, ...older: ShopRun[]): void {
  Object.assign(shop.github.newest, { createdAt: undefined, conclusion: undefined, first: undefined }, newest);
  shop.github.older.splice(0, shop.github.older.length, ...older);
}

const oldRun = (over: Partial<ShopRun> = {}): ShopRun => ({ id: 7, second: "ok", finishedAt: hoursAgo(30), ...over });

function passing(shops: readonly Shop[], t: TestContext) {
  const lines: string[] = [];
  const clock = { now: NOW };
  const options: Pass = { projects: shops.map(({ entry }) => entry), open: opening(shops), state: stateFile(t), log: (line) => void lines.push(line), github: shops.length === 1 ? shops[0]!.github : several(shops), now: () => clock.now };
  return { lines, clock, options };
}

const fyis = async (library: Library) => (await library.list("fyi")).map(({ fields }) => fields).filter(({ about }) => !about.startsWith("contract_"));

async function assertReported(library: Library, link: keyof typeof LINKS, run: string, lines: readonly string[]): Promise<string> {
  const recorded = await fyis(library);
  assert.equal(recorded.length, 1, `one FYI: ${JSON.stringify({ recorded, lines })}`);
  const [fyi] = recorded;
  assert.equal(fyi!.reason, "broken", JSON.stringify(fyi));
  assert.ok(fyi!.about.endsWith(run), `about the green run ${run}: ${fyi!.about}`);
  const said = `${fyi!.title}. ${fyi!.what}`;
  assert.match(said, LINKS[link].says, `names the broken link "${link}"`);
  for (const other of LINKS[link].not) assert.doesNotMatch(said, other, `names only the broken link "${link}"`);
  return said;
}

const unfetchable = (missing: () => boolean) => (where: string): Git => {
  const real = gitIn(where);
  return async (args) => {
    if (missing() && ["ls-tree", "show", "fetch"].includes(args[0]!)) throw new Error("fatal: Not a valid object name");
    return real(args);
  };
};

const count = async (library: Library, lines: readonly string[], expected: number) => {
  const recorded = await fyis(library);
  assert.equal(recorded.length, expected, JSON.stringify({ recorded, lines }));
};

const verified = (library: Library, contracts: readonly string[]) =>
  Promise.all(contracts.map(async (id) => (await contractHealth(library).health(id)).verified.state));

test("3.33 · A project whose CI was not read, its jobs failing to load, is reported in an FYI of reason broken about the green run, saying CI not read and the failure", async (t) => {
  const shop = await shopProject(t, { before: async (route) => { if (route.endsWith("/jobs")) throw new Error(`Command failed: gh api ${route}\ngh: Server Error (HTTP 500)\n`); } });
  runs(shop, oldRun());
  const { options, lines } = passing([shop], t);

  await pass(options);
  const said = await assertReported(shop.library, "CI not read", "/acme/shop/actions/runs/7", lines);
  assert.match(said, /HTTP 500/);
});

test("3.33 · A project whose run could not be read, its commit not in the clone, is reported as CI not read with why", async (t) => {
  const shop = await shopProject(t);
  runs(shop, oldRun());
  const { options, lines } = passing([shop], t);

  await pass({ ...options, git: unfetchable(() => true) });
  const said = await assertReported(shop.library, "CI not read", "/acme/shop/actions/runs/7", lines);
  assert.match(said, /could not (be )?fetch/i);
});

test("3.33 · A project whose run was read with no planned contract given a verdict by a test is reported as no test matched", async (t) => {
  const shop = await shopProject(t, { titles: ["1.7 · The basket shows its total", "1.8 · An empty basket says so"] });
  runs(shop, oldRun());
  const { options, lines } = passing([shop], t);

  await pass(options);
  await assertReported(shop.library, "no test matched", "/acme/shop/actions/runs/7", lines);
});

test("3.33 · A project whose matched tests were all skipped, so no contract passes, is reported as no part finished", async (t) => {
  const shop = await shopProject(t);
  runs(shop, oldRun({ first: "skipped", second: "skipped" }));
  const { options, lines } = passing([shop], t);

  await pass(options);
  assert.deepEqual(await verified(shop.library, shop.contracts), ["not-checked", "not-checked"], JSON.stringify(lines));
  await assertReported(shop.library, "no part finished", "/acme/shop/actions/runs/7", lines);
});

test("3.33 · A project whose newest run fails every matched test, with an older green run over a day old, is reported as no part finished about the green run", async (t) => {
  const shop = await shopProject(t);
  runs(shop, { id: 8, first: "not ok", second: "not ok", conclusion: "failure", finishedAt: hoursAgo(1) }, oldRun());
  const { options, lines } = passing([shop], t);

  await pass(options);
  assert.deepEqual(await verified(shop.library, shop.contracts), ["failing", "failing"], JSON.stringify(lines));
  await assertReported(shop.library, "no part finished", "/acme/shop/actions/runs/7", lines);
});

test("3.33 · A project with passing contracts only in a part that lacks one, beside a part with no contracts, is reported as no part finished", async (t) => {
  const shop = await shopProject(t);
  await shop.library.addContract({ title: "1.3 · A saved basket is restored", capability: shop.capability });
  await shop.library.addCapability({ title: "2 · Payment pages", story: shop.story, proposed: false });
  runs(shop, oldRun());
  const { options, lines } = passing([shop], t);

  await pass(options);
  assert.deepEqual(await verified(shop.library, shop.contracts), ["passing", "passing"], JSON.stringify(lines));
  await assertReported(shop.library, "no part finished", "/acme/shop/actions/runs/7", lines);
});

test("3.33 · Each project's report lands in its own library about its own run, and a project with a green part gets none", async (t) => {
  const green = await shopProject(t, { repository: "acme/green" });
  const unmatched = await shopProject(t, { repository: "acme/unmatched", titles: ["1.7 · The basket shows its total"] });
  const unfinished = await shopProject(t, { repository: "acme/unfinished" });
  runs(green, oldRun());
  runs(unmatched, oldRun({ id: 11 }));
  runs(unfinished, oldRun({ id: 12, second: "not ok" }));
  const { options, lines } = passing([green, unmatched, unfinished], t);

  await pass(options);
  await count(green.library, lines, 0);
  await assertReported(unmatched.library, "no test matched", "/acme/unmatched/actions/runs/11", lines);
  await assertReported(unfinished.library, "no part finished", "/acme/unfinished/actions/runs/12", lines);
});

test("3.33 · A project is reported once: later passes sharing the state file record no second FYI, a newer run read with a passing contract but no green part included, and what was reported is kept beside the state file", async (t) => {
  const shop = await shopProject(t);
  runs(shop, oldRun({ first: "not ok", second: "not ok" }));
  const { options, lines, clock } = passing([shop], t);

  await pass(options);
  await count(shop.library, lines, 1);
  await pass(options);
  await count(shop.library, lines, 1);

  runs(shop, { id: 8, second: "not ok", finishedAt: hoursAgo(1) }, oldRun({ first: "not ok", second: "not ok" }));
  await pass(options);
  assert.deepEqual(await verified(shop.library, shop.contracts), ["passing", "failing"], JSON.stringify(lines));
  await count(shop.library, lines, 1);

  clock.now = new Date(NOW.getTime() + 72 * 3_600_000);
  await pass(options);
  await count(shop.library, lines, 1);

  forgetAllButTheRunsRead(options.state);
  await pass(options);
  await count(shop.library, lines, 2);
});

test("3.33 · What was reported is kept under the library's identity: the same name under another identity with the same state file is reported into its library, and neither is reported twice", async (t) => {
  const first = await shopProject(t);
  const second = await shopLibrary(t);
  runs(first, oldRun({ second: "not ok" }));
  const { options, lines } = passing([first], t);
  const as = (identity: string, library: Library) => pass({ ...options, projects: [{ ...first.entry, identity }], open: opening([], { [first.name]: library }) });

  await as("db.old:5432/shop#16384", first.library);
  await as("db.new:5432/shop#16384", second.library);
  await count(first.library, lines, 1);
  await count(second.library, lines, 1);

  await as("db.old:5432/shop#16384", first.library);
  await as("db.new:5432/shop#16384", second.library);
  await count(first.library, lines, 1);
  await count(second.library, lines, 1);
});

test("3.33 · After a green part ends a report, a later loss of every green is reported afresh", async (t) => {
  const shop = await shopProject(t);
  const red = oldRun({ second: "not ok" });
  runs(shop, red);
  const { options, lines } = passing([shop], t);

  await pass(options);
  await count(shop.library, lines, 1);

  runs(shop, { id: 8, second: "ok", finishedAt: hoursAgo(3) }, red);
  await pass(options);
  assert.deepEqual(await verified(shop.library, shop.contracts), ["passing", "passing"], JSON.stringify(lines));
  await count(shop.library, lines, 1);

  runs(shop, { id: 9, second: "not ok", finishedAt: hoursAgo(1) }, { id: 8, second: "ok", finishedAt: hoursAgo(3) }, red);
  await pass(options);
  assert.deepEqual(await verified(shop.library, shop.contracts), ["passing", "failing"], JSON.stringify(lines));
  await count(shop.library, lines, 2);
  await pass(options);
  await count(shop.library, lines, 2);
});

test("3.33 · A project is reported though its newest run is fresh, when an older green one finished over a day ago", async (t) => {
  const shop = await shopProject(t);
  runs(shop, { id: 8, second: "not ok", finishedAt: hoursAgo(1) }, { id: 6, second: "not ok", finishedAt: hoursAgo(25) });
  const { options, lines } = passing([shop], t);

  await pass(options);
  await assertReported(shop.library, "no part finished", "/acme/shop/actions/runs/6", lines);
});

async function due(t: TestContext): Promise<Shop> {
  const shop = await shopProject(t, { repository: "acme/due" });
  runs(shop, oldRun({ second: "not ok" }));
  return shop;
}

const assertDueReported = (shop: Shop, lines: readonly string[]) => assertReported(shop.library, "no part finished", "/acme/due/actions/runs/7", lines);

const young: { what: string; run: Partial<ShopRun> }[] = [
  { what: "finished 23 hours ago", run: { finishedAt: hoursAgo(23) } },
  { what: "started 30 hours ago and finished 23 hours ago", run: { createdAt: hoursAgo(30), finishedAt: hoursAgo(23) } },
];

for (const { what, run } of young) {
  test(`3.33 · A project whose green run ${what} is not reported, and is reported two hours later`, async (t) => {
    const shop = await shopProject(t);
    runs(shop, { second: "not ok", ...run });
    const { options, lines, clock } = passing([shop], t);

    await pass(options);
    assert.deepEqual(await verified(shop.library, shop.contracts), ["passing", "failing"], JSON.stringify(lines));
    await count(shop.library, lines, 0);

    clock.now = new Date(NOW.getTime() + 2 * 3_600_000);
    await pass(options);
    await assertReported(shop.library, "no part finished", "/acme/shop/actions/runs/7", lines);
  });
}

test("3.33 · A project whose only run over a day old failed, or whose old green run is not its storytree.yml's, is not reported, while one due beside it is", async (t) => {
  const behind = await shopProject(t, { repository: "acme/behind" });
  const alone = await shopProject(t, { repository: "acme/alone" });
  const unwired = await shopProject(t, { repository: "acme/unwired", wired: false });
  runs(behind, { id: 8, second: "not ok", finishedAt: hoursAgo(1) }, oldRun({ second: "not ok", conclusion: "failure" }));
  runs(alone, oldRun({ second: "not ok", conclusion: "failure" }));
  runs(unwired, oldRun({ second: "not ok" }));
  const beside = await due(t);
  const { options, lines } = passing([behind, alone, unwired, beside], t);

  await pass(options);
  await assertDueReported(beside, lines);
  for (const shop of [behind, alone, unwired]) await count(shop.library, lines, 0);
});

test("3.33 · A project with a green part is not reported, whether or not its other parts are finished, while one with none beside it is", async (t) => {
  const whole = await shopProject(t, { repository: "acme/whole" });
  const part = await shopProject(t, { repository: "acme/part" });
  const payment = await part.library.addCapability({ title: "2 · Payment pages", story: part.story, proposed: false });
  await part.library.addContract({ title: "2.1 · The card form refuses an expired card", capability: payment.id });
  runs(whole, oldRun());
  runs(part, oldRun());
  const beside = await due(t);
  const { options, lines } = passing([whole, part, beside], t);

  await pass(options);
  await pass(options);
  await assertDueReported(beside, lines);
  for (const shop of [whole, part]) {
    assert.deepEqual(await verified(shop.library, shop.contracts), ["passing", "passing"], JSON.stringify(lines));
    await count(shop.library, lines, 0);
  }
});

test("3.33 · A project with no planned contracts is not reported, whether its run was read or not, while one with some beside it is", async (t) => {
  const read = await shopProject(t, { repository: "acme/read", titles: [] });
  const unread = await shopProject(t, { repository: "acme/unread", titles: [], before: async (route) => { if (route.endsWith("/jobs")) throw new Error("gh: Server Error (HTTP 500)"); } });
  runs(read, oldRun());
  runs(unread, oldRun());
  const beside = await due(t);
  const { options, lines } = passing([read, unread, beside], t);

  await pass(options);
  await pass(options);
  await assertDueReported(beside, lines);
  for (const shop of [read, unread]) await count(shop.library, lines, 0);
});

test("3.33 · A project whose report cannot be recorded is said in the log, the next project is reported, and it is reported on a later pass", async (t) => {
  const refused = await shopProject(t, { repository: "acme/refused" });
  const next = await shopProject(t, { repository: "acme/next" });
  runs(refused, oldRun({ second: "not ok" }));
  runs(next, oldRun({ second: "not ok" }));
  const { options, lines } = passing([refused, next], t);
  const refusing: Library = { ...refused.library, recordFyi: async () => { throw new Error("the library refused the write"); } };

  await pass({ ...options, open: opening([refused, next], { [refused.name]: refusing }) });
  assert.equal(lines.filter((line) => line.includes(refused.name) && line.includes("the library refused the write")).length, 1, JSON.stringify(lines));
  await count(refused.library, lines, 0);
  await count(next.library, lines, 1);

  await pass(options);
  await count(refused.library, lines, 1);
  await count(next.library, lines, 1);
});

test("3.33 · A project whose look for a green run fails is said in the log, the next project is reported, and it is reported on a later pass", async (t) => {
  let failing = true;
  let looks = 0;
  const lost = await shopProject(t, { repository: "acme/lost", before: async (route) => {
    if (!route.includes("/workflows/storytree.yml/runs")) return;
    looks += 1;
    if (failing && looks > 1) throw new Error(`Command failed: gh api ${route}\ngh: Bad Gateway (HTTP 502)\n`);
  } });
  const next = await shopProject(t, { repository: "acme/next" });
  runs(lost, oldRun({ second: "not ok" }));
  runs(next, oldRun({ second: "not ok" }));
  const { options, lines } = passing([lost, next], t);

  await pass(options);
  assert.equal(lines.filter((line) => line.includes(lost.name) && line.includes("HTTP 502")).length, 1, JSON.stringify(lines));
  await count(lost.library, lines, 0);
  await count(next.library, lines, 1);

  failing = false;
  await pass(options);
  await count(lost.library, lines, 1);
  await count(next.library, lines, 1);
});

const shownByTheRunRead: { link: keyof typeof LINKS; titles?: readonly string[] }[] = [
  { link: "no part finished" },
  { link: "no test matched", titles: ["1.7 · The basket shows its total"] },
];

for (const { link, titles } of shownByTheRunRead) {
  test(`3.33 · A project whose run was read under a day old, and whose newer run cannot then be fetched, is reported as ${link} about the run read, not as CI not read, and the newer run is read once it can be`, async (t) => {
    const shop = await shopProject(t, titles === undefined ? {} : { titles });
    const first = oldRun({ second: "not ok", finishedAt: hoursAgo(23) });
    runs(shop, first);
    const { options, lines, clock } = passing([shop], t);
    let missing = false;
    const git = unfetchable(() => missing);

    await pass({ ...options, git });
    await count(shop.library, lines, 0);

    runs(shop, { id: 8, first: "not ok", second: "ok", finishedAt: hoursAgo(-1) }, first);
    clock.now = new Date(NOW.getTime() + 2 * 3_600_000);
    missing = true;
    await pass({ ...options, git });
    assert.equal(lines.filter((line) => line.includes(shop.name) && line.includes("/actions/runs/8") && line.includes("could not fetch")).length, 1, JSON.stringify(lines));
    await assertReported(shop.library, link, "/acme/shop/actions/runs/7", lines);

    missing = false;
    await pass({ ...options, git });
    assert.equal(lines.filter((line) => line.includes(shop.name) && line.includes("/actions/runs/8") && line.includes("contracts passing")).length, 1, JSON.stringify(lines));
    if (titles === undefined) assert.deepEqual(await verified(shop.library, shop.contracts), ["failing", "passing"], JSON.stringify(lines));
    await count(shop.library, lines, 1);
  });
}

const LOOK_FAILURE = "Server Error (HTTP 500)";

const secondFailures: { what: string; failure: string; oldRunLook?: boolean; open?: (shop: Shop) => Promise<Library> }[] = [
  { what: "the look for an old green run", failure: "Bad Gateway (HTTP 502)", oldRunLook: true },
  { what: "the opening of its library", failure: "the library refused the connection", open: async () => { throw new Error("the library refused the connection"); } },
  { what: "the read of its plan", failure: "the plan could not be read", open: async (shop) => ({ ...shop.library, projectTree: async () => { throw new Error("the plan could not be read"); } }) },
];

for (const { what, failure, oldRunLook, open } of secondFailures) {
  test(`3.33 · When a project's own look fails and then ${what} fails with another error, both are said in the log with the project, and the next project is reported`, async (t) => {
    let failing = true;
    let looks = 0;
    const lost = await shopProject(t, { repository: "acme/lost", before: async (route) => {
      if (!failing || !route.includes("/workflows/storytree.yml/runs")) return;
      looks += 1;
      if (looks === 1) throw new Error(`Command failed: gh api ${route}\ngh: ${LOOK_FAILURE}\n`);
      if (oldRunLook) throw new Error(`Command failed: gh api ${route}\ngh: ${failure}\n`);
    } });
    const next = await shopProject(t, { repository: "acme/next" });
    runs(lost, oldRun({ second: "not ok" }));
    runs(next, oldRun({ second: "not ok" }));
    const { options, lines } = passing([lost, next], t);
    const opened = opening([lost, next]);

    await pass({ ...options, open: async (name) => (failing && open !== undefined && name === lost.name ? open(lost) : opened(name)) });
    const said = (message: string) => lines.filter((line) => line.includes(lost.name) && line.includes(message)).length;
    assert.equal(said(LOOK_FAILURE), 1, JSON.stringify(lines));
    assert.equal(said(failure), 1, JSON.stringify(lines));
    await count(lost.library, lines, 0);
    await count(next.library, lines, 1);

    failing = false;
    await pass(options);
    await count(lost.library, lines, 1);
  });
}

test("3.33 · The report says how many contracts are planned, passing, failing and with no verdict", async (t) => {
  const shop = await shopProject(t);
  const proved = await shop.library.addContract({ title: "1.3 · A saved basket is restored", capability: shop.capability });
  await contractHealth(shop.library).recordVerified(proved.id, "passing", { by: "the project's CI", source: "ci" });
  for (const title of ["1.4 · A paid order is not charged twice", "1.5 · The basket shows its total", "1.6 · An empty basket says so"]) await shop.library.addContract({ title, capability: shop.capability });
  runs(shop, oldRun({ second: "not ok" }));
  const { options, lines } = passing([shop], t);

  await pass(options);
  const said = await assertReported(shop.library, "no part finished", "/acme/shop/actions/runs/7", lines);
  assert.match(said, /\bplanned contracts?:? 6\b|\b6 planned\b/i, "6 planned");
  assert.match(said, /\b2(?: contracts?)?(?: are)? passing\b|\bpassing:? 2\b/i, "2 passing");
  assert.match(said, /\b1(?: contracts?)?(?: is)? failing\b|\bfailing:? 1\b/i, "1 failing");
  assert.match(said, /\b3(?: contracts?)?(?: have| are)?(?: with)? (?:no verdict|not checked)\b|(?:\bno verdict|\bnot checked):? 3\b/i, "3 with no verdict");
});
