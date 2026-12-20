import assert from "node:assert/strict";
import { test } from "node:test";

import { quietFor, waitUntil } from "@storytree/test-waits";
import { islandRoads, ROUTING_AT_ONCE, islandRoadsWhenRouted, knownIslandRoads, pageIslandRouter, roadsShelf, routeIslandInWorker, shelveRoadsOn, subscribeRoads, type IslandRoads, type RoadsAsk, type RoadsWorker } from "./island-roads.js";
import { answerAsk } from "../door/territory-worker.js";
import { linkLayout, LIBRARY_LAND } from "./link-layout.js";
import { type Coast, type TerritoryMap } from "./territories.js";

const round = (radius: number): Coast => [Array.from({ length: 96 }, (_, i) => ({ x: radius * Math.cos(i * Math.PI / 48), z: radius * Math.sin(i * Math.PI / 48) }))];
const LIBRARY_RADIUS = Math.sqrt(LIBRARY_LAND / Math.PI);
const shares = [
  { capability: "a", title: "1 · Alpha", lines: 900 }, { capability: "b", title: "2 · Beta", lines: 700 }, { capability: "c", title: "3 · Gamma", lines: 500 },
  { capability: "d", title: "4 · Delta", lines: 300 }, { capability: "e", title: "5 · Epsilon", lines: 200 }, { lines: 150 },
];
const links = [{ from: "z1", to: "a" }, { from: "z2", to: "a" }, { from: "z3", to: "b" }, { from: "c", to: "y" },
  { from: "d", to: "a" }, { from: "e", to: "d" }, { from: "e", to: "b" }];
const docks = (r: number) => [{ local: { x: r, z: 0 }, links: ["z1->a", "z2->a", "z3->b"] }, { local: { x: -r, z: 0 }, links: ["c->y"] }];
const names = (map: TerritoryMap) => map.territories.flatMap((t, at) => {
  const sites = map.cells.filter((c) => c.territory === at).map((c) => c.site);
  return t.capability === undefined ? [] : [{ capability: t.capability, title: t.title ?? t.capability, x: sites.reduce((s, p) => s + p.x, 0) / sites.length, z: sites.reduce((s, p) => s + p.z, 0) / sites.length }];
});
const laid = (radius: number, among: typeof links = links) => {
  const coast = round(radius), map = linkLayout(shares, coast, among, docks(radius));
  return { map, roads: islandRoads(map, among, docks(radius), names(map)) };
};
const library = laid(LIBRARY_RADIUS), small = laid(LIBRARY_RADIUS / 2);
const LINKS = ["d->a", "e->d", "e->b", "arrive:0->a", "arrive:0->b", "c->leave:1"];

const fresh = (): RoadsAsk => {
  const map = structuredClone(library.map);
  return { map, links, docks: docks(LIBRARY_RADIUS), names: names(map) };
};
const carried = (roads: IslandRoads) => [...new Set(roads.segments.flatMap((s) => s.links))].sort();
const byHand = () => {
  const asked: RoadsAsk[] = [], answers: { resolve(r: IslandRoads): void; reject(e: Error): void }[] = [];
  const router = (a: RoadsAsk) => { asked.push(a); return new Promise<IslandRoads>((resolve, reject) => { answers.push({ resolve, reject }); }); };
  return { router, asked, answers };
};

test("11.2 selecting an island draws its territories without waiting on its roads: the roads arrive when routed, and are had at once after", async () => {
  const ask = fresh(), { router, asked, answers } = byHand();
  let heard = 0;
  const unsubscribe = subscribeRoads(() => { heard++; });
  try {
    assert.equal(islandRoadsWhenRouted(ask, router, new AbortController().signal), undefined, "nothing is routed on the page while it is drawn");
    assert.deepEqual(asked, [ask], "the router is asked for the island");
    assert.equal(knownIslandRoads(ask), undefined);
    const roads = library.roads;
    answers[0]!.resolve(roads);
    await waitUntil(() => heard === 1 || undefined, 2000, "the roads to arrive");
    assert.equal(knownIslandRoads(ask), roads, "the roads are kept for the island when they arrive");
    assert.equal(islandRoadsWhenRouted(ask, router, new AbortController().signal), roads, "the next ask has them at once");
    assert.equal(asked.length, 1, "and routes nothing again");
  } finally { unsubscribe(); }
});

test("11.2 an island's routed roads outlive the run on the page's storage: after a restart an unchanged island has them at once, routing nothing; a changed island, another story, a stale entry or an unreadable one routes again", async () => {
  const stored = new Map<string, string>();
  const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
  shelveRoadsOn(roadsShelf(storage));
  try {
    const { router, asked, answers } = byHand(), shown = new AbortController().signal;
    const ask = { ...fresh(), story: "s" }, roads = library.roads;
    islandRoadsWhenRouted(ask, router, shown);
    answers[0]!.resolve(roads);
    await waitUntil(() => knownIslandRoads(ask) ?? undefined, 2000, "the roads to arrive");
    shelveRoadsOn(roadsShelf(storage));
    const again = { ...fresh(), story: "s" };
    assert.deepEqual(knownIslandRoads(again), roads, "the unchanged island's roads are had at once from storage");
    assert.deepEqual(islandRoadsWhenRouted(again, router, shown), roads);
    assert.equal(asked.length, 1, "and nothing is routed again");
    const relinked = { ...fresh(), story: "s", links: links.slice(1) };
    assert.equal(knownIslandRoads(relinked), undefined, "an island changed since its roads were kept routes again");
    assert.equal(knownIslandRoads({ ...fresh(), story: "t" }), undefined, "another story's island has none of them");
    assert.equal(knownIslandRoads(fresh()), undefined, "an island named by no story reads no storage");
    const entry = JSON.parse(stored.get("storytree.roads.s")!) as { key: string };
    stored.set("storytree.roads.s", JSON.stringify({ ...entry, key: "an older routing's key" }));
    shelveRoadsOn(roadsShelf(storage));
    assert.equal(knownIslandRoads({ ...fresh(), story: "s" }), undefined, "an entry kept under another key is ignored");
    stored.set("storytree.roads.s", "{not json");
    stored.set("storytree.roads.u", JSON.stringify({ key: entry.key, roads: { segments: [] } }));
    shelveRoadsOn(roadsShelf(storage));
    assert.equal(knownIslandRoads({ ...fresh(), story: "s" }), undefined, "an unreadable entry is ignored");
    assert.equal(knownIslandRoads({ ...fresh(), story: "u" }), undefined, "and so is one missing its parts");
    shelveRoadsOn(roadsShelf({ getItem: () => null, setItem: () => { throw new Error("full"); } }));
    const full = { ...fresh(), story: "s" };
    islandRoadsWhenRouted(full, router, shown);
    answers[1]!.resolve(roads);
    await waitUntil(() => knownIslandRoads(full) ?? undefined, 2000, "roads kept for the run when storage is full");
    assert.equal(roadsShelf(undefined), undefined, "no storage, no shelf");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("Access is denied for this document"); } });
    try { assert.equal(roadsShelf(), undefined, "a page that refuses its storage has no shelf, and still routes"); } finally { delete (globalThis as { localStorage?: unknown }).localStorage; }
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    try { roadsShelf()?.write("v", "k", roads); assert.ok(stored.has("storytree.roads.v"), "the page's own storage is the shelf by default"); } finally { delete (globalThis as { localStorage?: unknown }).localStorage; }
  } finally { shelveRoadsOn(undefined); }
});

test("11.2 an island overtaken before its roads arrive keeps none, and says nothing of a routing that failed; one not overtaken says why", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const { router, answers } = byHand();
  const overtaken = new AbortController(), other = fresh();
  islandRoadsWhenRouted(other, router, overtaken.signal);
  overtaken.abort();
  answers[0]!.resolve(library.roads);
  const failing = new AbortController(), third = fresh();
  islandRoadsWhenRouted(third, router, failing.signal);
  failing.abort();
  answers[1]!.reject(new Error("overtaken routing failed"));
  const fourth = fresh();
  islandRoadsWhenRouted(fourth, router, new AbortController().signal);
  answers[2]!.reject(new Error("no coast"));
  await waitUntil(() => logged.mock.callCount() > 0 || undefined, 2000, "the failure to be logged");
  assert.equal(knownIslandRoads(other), undefined, "an overtaken island keeps no roads");
  assert.deepEqual(logged.mock.calls.map((c) => (c.arguments[1] as Error).message), ["no coast"], "only the failure of an island still shown is logged");
});

test("11.2 every island's roads route a few at a time: the rest wait their turn, and an island let go while it waits is never routed", async () => {
  const { router, asked, answers } = byHand();
  const islands = Array.from({ length: ROUTING_AT_ONCE + 2 }, () => ({ ask: fresh(), shown: new AbortController() }));
  for (const { ask, shown } of islands) islandRoadsWhenRouted(ask, router, shown.signal);
  assert.equal(asked.length, ROUTING_AT_ONCE, `${ROUTING_AT_ONCE} islands route at once`);
  islands[ROUTING_AT_ONCE]!.shown.abort();
  answers[0]!.resolve(library.roads);
  await waitUntil(() => asked.length === ROUTING_AT_ONCE + 1 || undefined, 2000, "the next island waiting to route");
  assert.equal(asked.at(-1), islands[ROUTING_AT_ONCE + 1]!.ask, "the island let go is passed over");
  islands[1]!.shown.abort();
  answers[1]!.reject(new Error("overtaken"));
  answers[2]!.resolve(library.roads);
  await quietFor(() => asked.length > ROUTING_AT_ONCE + 1, 100, "an island let go routed");
});

test("11.2 the territory worker routes the island's roads it is asked for, every link on a road, in a form it can post; a search it is asked is searched", () => {
  const ask = fresh(), answered = answerAsk({ roads: ask });
  assert.ok("roads" in answered, "it answers roads");
  assert.deepEqual(carried(answered.roads), [...LINKS].sort(), "every link the island has is on a road");
  assert.deepEqual(structuredClone(answered), answered, "the answer survives the post back to the page");
  const failed = answerAsk({ roads: { ...ask, map: { ...ask.map, cells: null as unknown as TerritoryMap["cells"] } } });
  assert.match("error" in failed ? failed.error : "", /null/, "it says what failed");
  const searched = answerAsk({ shares, coast: round(LIBRARY_RADIUS), links, docks: docks(LIBRARY_RADIUS), steps: 1 });
  assert.ok("found" in searched && searched.found !== undefined && Object.keys(searched.found.seeds).length === shares.length, "a search finds seeds for each territory");
});

test("11.2 the roads route in the territory worker the page names, else on the page; a worker that fails to load leaves them to the page", async () => {
  const started: string[] = [], posted: unknown[] = [];
  const was = (globalThis as { Worker?: unknown }).Worker;
  (globalThis as { Worker?: unknown }).Worker = class { constructor(script: string) { started.push(script); } postMessage(m: unknown) { posted.push(m); } terminate() {} };
  const ask = fresh();
  try {
    const router = pageIslandRouter({ querySelector: (q: string) => (q === 'meta[name="storytree-territory-worker"]' ? { getAttribute: () => "territory-worker.js" } : null) } as unknown as Pick<Document, "querySelector">);
    void router(ask, new AbortController().signal);
    assert.deepEqual(started, ["territory-worker.js"], "it starts the script the page names");
    assert.deepEqual(posted, [{ roads: ask }], "and posts it the island");
  } finally { (globalThis as { Worker?: unknown }).Worker = was; }
  const onPage = await pageIslandRouter({ querySelector: () => null })(ask, new AbortController().signal);
  assert.deepEqual(carried(onPage), [...LINKS].sort(), "a page with no worker routes them itself, after a frame");
});

test("11.2 a routing in a worker answers what it posts, fails on the error it posts, ends it when overtaken, and falls back to the page when it fails to load", async () => {
  const ask = fresh(), roads = library.roads;
  const worker = (ended: string[], then: (w: RoadsWorker) => void): RoadsWorker => {
    const w: RoadsWorker = { postMessage() { queueMicrotask(() => then(w)); }, terminate() { ended.push("ended"); }, onmessage: null, onerror: null };
    return w;
  };
  const answeredEnds: string[] = [];
  assert.equal(await routeIslandInWorker(() => worker(answeredEnds, (w) => w.onmessage?.({ data: { roads } })))(ask, new AbortController().signal), roads);
  assert.deepEqual(answeredEnds, ["ended"], "a worker that answers is ended");
  const failedEnds: string[] = [];
  await assert.rejects(routeIslandInWorker(() => worker(failedEnds, (w) => w.onmessage?.({ data: { error: "no coast" } })))(ask, new AbortController().signal), /no coast/);
  assert.deepEqual(failedEnds, ["ended"], "a worker that fails is ended");
  const overtakenEnds: string[] = [], overtaken = new AbortController(), running = routeIslandInWorker(() => worker(overtakenEnds, () => {}))(ask, overtaken.signal);
  overtaken.abort(new Error("overtaken"));
  await assert.rejects(running, /overtaken/);
  assert.deepEqual(overtakenEnds, ["ended"], "an overtaken worker is ended");
  const unloaded: string[] = [], fallback = async () => roads;
  assert.equal(await routeIslandInWorker(() => worker(unloaded, (w) => w.onerror?.({})), fallback)(ask, new AbortController().signal), roads, "a worker that fails to load leaves the routing to the page");
  assert.deepEqual(unloaded, ["ended"]);
  assert.equal(await routeIslandInWorker(() => { throw new Error("no workers here"); }, fallback)(ask, new AbortController().signal), roads, "so does one that cannot start");
});
