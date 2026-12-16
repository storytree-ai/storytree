import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import { waitUntil } from "@storytree/test-waits";

import type { AnnotatedCapability, AnnotatedTree } from "@storytree/library";
import { workStates } from "@storytree/arc-surface";
import type { CapabilityLine, ScopeLevel, StoryPanel } from "@storytree/forest";

import { drillDown } from "../drill-down/drill-down.js";
import { microscope } from "../drill-down/microscope.js";
import { namesShown, scopeDrawing, scopeSection } from "./microscope.js";
import { panelFolds } from "./panel-folds.js";
import { renderStoryPanel } from "./story-panel.js";
import { PARKED_FILL, WORD_FILL } from "./territory-land.js";

const capability = (id: string): CapabilityLine => ({ id, title: `The ${id}`, description: `What ${id} does.`, reported: "passing", status: "healthy", contracts: [] });

const B = "The b, whose name runs long enough to be cut";
const files = ["src/a/own.ts", "src/a/x/index.ts", "src/a/x/deep/index.ts", "src/a/x/deep/two.ts", "src/a/x/deep/inner/index.ts", "src/a/x/wide/index.ts"];
const survey = {
  s: {
    files: [...files.map((path) => ({ path, lines: 40, capability: "a" })), { path: "src/b/b.ts", lines: 60, capability: "b" }],
    imports: [
      { from: "src/a/own.ts", to: "src/a/x/index.ts" },
      { from: "src/a/x/index.ts", to: "src/a/x/deep/index.ts" },
      { from: "src/a/x/deep/inner/index.ts", to: "src/a/x/wide/index.ts" },
    ],
    edges: [{ story: "s", from: "a", to: "b", typeOnly: false, files: [{ from: "src/a/x/deep/inner/index.ts", to: "src/b/b.ts", typeOnly: false }] }],
    parts: {
      capabilities: {
        a: [{
          folder: "src/a/x", files: ["src/a/x/index.ts"], parts: [
            { folder: "src/a/x/deep", files: ["src/a/x/deep/index.ts", "src/a/x/deep/two.ts"], parts: [{ folder: "src/a/x/deep/inner", files: ["src/a/x/deep/inner/index.ts"], parts: [] }] },
            { folder: "src/a/x/wide", files: ["src/a/x/wide/index.ts"], parts: [] },
          ],
        }],
      },
    },
  },
};
const surveys = {
  ...survey,
  t: { files: [{ path: "src/c.ts", lines: 10, capability: "c" }], edges: [{ story: "s", from: "c", to: "a", typeOnly: false, files: [{ from: "src/c.ts", to: "src/a/x/wide/index.ts", typeOnly: false }] }] },
};
const plan = {
  story: "s", title: "Story s",
  capabilities: [{ id: "a", title: "The a", status: "healthy" as const }, { id: "b", title: B, status: "untested" as const, parked: true }],
  edges: [{ from: "a", to: "b" }],
  names: new Map([["s", "Story s"], ["a", "The a"], ["b", B], ["t", "Story t"], ["c", "The c"]]),
};
const story: StoryPanel = { story: "s", title: "Story s", description: "What s is.", capabilities: [capability("a"), capability("b")], microscope: microscope(plan, surveys) };

function page(drawn: StoryPanel = story) {
  const window = new Window();
  const host = window.document.createElement("aside") as unknown as HTMLElement;
  window.document.body.appendChild(host as never);
  const folds = panelFolds();
  const draw = async (selected: string | undefined): Promise<void> => {
    host.innerHTML = renderStoryPanel(drawn, selected);
    folds.draw(host);
    await settled();
  };
  const settled = () => waitUntil(() => host.querySelector("[data-scope-pending]") === null, 10_000, "the microscope's level laid out");
  const section = () => host.querySelector<HTMLElement>(".panel-microscope")!;
  const shown = () => [...section().querySelectorAll<SVGElement>("[data-scope-child]")].map((child) => child.getAttribute("data-scope-child"));
  const trail = () => [...section().querySelectorAll(".scope-trail > *:not(.scope-step)")].map((crumb) => crumb.textContent);
  const gates = () => [...section().querySelectorAll(".scope-gate")].map((gate) => gate.getAttribute("data-scope-gate"));
  const click = async (selector: string) => {
    const target = section().querySelector(selector);
    assert.ok(target, `the microscope offers ${selector}`);
    target.dispatchEvent(new window.MouseEvent("click", { bubbles: true }) as never);
    await settled();
  };
  const press = async (selector: string, key: string) => {
    section().querySelector(selector)!.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }) as never);
    await settled();
  };
  const road = (from: string, to: string) => {
    const end = (what: string) => {
      const gate = [...section().querySelectorAll(".scope-gate")].find((each) => each.getAttribute("data-scope-gate") === what);
      if (gate !== undefined) return gate.getAttribute("data-scope-post")!;
      const junction = [...section().querySelectorAll(".scope-junction")].find((each) => each.getAttribute("data-scope-junction") === what);
      return junction === undefined ? "none" : `${junction.getAttribute("cx")} ${junction.getAttribute("cy")}`;
    };
    return section().querySelector(".scope-roads")!.getAttribute("d")!.includes(`M${end(from)}L${end(to)}`);
  };
  const strays = () => (section().querySelector(".scope-roads")?.getAttribute("d") ?? "").split(/(?=M)/).filter((line) => line !== "" && ![...section().querySelectorAll(".scope-gate")].some((gate) => line.startsWith(`M${gate.getAttribute("data-scope-post")}L`)));
  return { draw, section, shown, trail, gates, click, press, road, strays, host, folds };
}

test("4.55 · the panel's microscope shows the one thing it is rooted on, drills into a capability's parts as deep as the code goes with a breadcrumb back up, and names the neighbour at each gate", async () => {
  const { draw, section, shown, trail, gates, click, press, road, strays, host, folds } = page();

  await draw(undefined);
  assert.deepEqual(shown(), ["a", "b"]);
  assert.equal(section().querySelector('[data-scope-child="a"]')?.getAttribute("data-pick-capability"), "a");
  assert.deepEqual(gates(), ["Story t"], "another island its code reaches is a gate named by its story");
  assert.ok(road("Story t", "a"), "its road leads to the capability it reaches");
  assert.equal(section().querySelector('[data-scope-child="b"]')?.getAttribute("fill"), PARKED_FILL.colour, "a parked capability is grey, as on the map");

  await draw("a");
  assert.deepEqual(shown(), ["src/a/x", "src/a/own.ts"], "a's own file in none of its parts sits loose on its level, one child per file, none with a's own id");
  assert.equal(section().querySelector('[data-scope-child="src/a/own.ts"]')?.querySelector("title")?.textContent, "own.ts", "named by its file name, not by The a");
  assert.deepEqual(trail(), ["Story s", "The a"]);
  assert.deepEqual(gates(), ["Story t", B]);
  const named = [...section().querySelectorAll(".scope-gate")].find((gate) => gate.getAttribute("data-scope-gate") === B)!.querySelector("text")!;
  assert.equal(named.firstChild?.textContent, "The b, whose name runs…", "a long name is cut on the drawing");
  assert.equal(named.querySelector("title")?.textContent, B, "and whole on hover");
  const kept = section();
  folds.draw(host);
  assert.ok(section() === kept, "drawing the panel's behaviours again replaces nothing");

  await press('[data-scope-child="src/a/x"]', "Enter");
  assert.deepEqual(shown(), ["src/a/x/deep", "src/a/x/wide", "src/a/x/index.ts"]);
  assert.deepEqual(trail(), ["Story s", "The a", "x"]);
  assert.deepEqual(gates(), ["Story t", B, "own.ts"], "x's gates name the capability's own file beside it by its file name, and the capabilities its code reaches");
  assert.deepEqual(strays(), [], "no straight line joins two parts where one's file imports the other's: the only roads are the gates'");
  await click('[data-scope-child="src/a/x/deep"]');
  assert.deepEqual(shown(), ["src/a/x/deep/inner", "src/a/x/deep/index.ts", "src/a/x/deep/two.ts"], "deep's own files sit loose beside its part, none with the level's id");
  assert.deepEqual(trail(), ["Story s", "The a", "x", "deep"]);
  assert.deepEqual(gates(), [B, "index.ts", "wide"], "deep's gates name the parts beside it inside x, x's own file by its file name, and the other capability");
  assert.ok(road(B, "src/a/x/deep/inner") && road("wide", "src/a/x/deep/inner"), "each gate's road leads to the part its files are in");

  await draw("a");
  assert.deepEqual(trail(), ["Story s", "The a", "x", "deep"]);
  await click('.scope-trail [data-scope-to="a:src/a/x"]');
  assert.deepEqual(shown(), ["src/a/x/deep", "src/a/x/wide", "src/a/x/index.ts"]);
  await click('.scope-trail [data-scope-to="a"]');
  assert.deepEqual(shown(), ["src/a/x", "src/a/own.ts"]);
  assert.ok(section().querySelector(".scope-trail [data-pick-story]"), "the story's crumb opens the story alone, as the panel's head does");

  await click('[data-scope-child="src/a/x"]');
  await draw("b");
  assert.deepEqual(trail(), ["Story s", B]);
});

test("4.55 · a part's gate for a loose file beside it is named by that file's name, never by the capability or part the file sits in", () => {
  const { levels } = microscope(plan, surveys);
  assert.deepEqual(levels["a:src/a/x"]!.gates.map(({ name }) => name), ["Story t", B, "own.ts"]);
  assert.deepEqual(levels["a:src/a/x/deep"]!.gates.map(({ name }) => name), [B, "index.ts", "wide"]);
  assert.deepEqual(levels["a"]!.children.map(({ id, title, lines, opens }) => [id, title, lines, opens]), [["src/a/x", "x", 40 * 5, "a:src/a/x"], ["src/a/own.ts", "own.ts", 40, undefined]], "a's own file is a leaf child with its own lines that opens nothing");
});

test("4.55 · where two of the microscope's names would be written over each other, the larger part's is written and the other's left to its hover", () => {
  const children = [{ id: "small", title: "2 · Small", lines: 10 }, { id: "large", title: "1 · Large", lines: 90 }, { id: "apart", title: "3 · Apart", lines: 5 }, { id: "below", title: "4 · Below", lines: 8 }];
  const places = new Map([["small", { x: 3, z: 2 }], ["large", { x: 0, z: 0 }], ["apart", { x: 0, z: 40 }], ["below", { x: 6, z: 9 }]]);
  assert.deepEqual(namesShown(children, places).map(({ child }) => child.id), ["large", "apart"]);
});

test("4.55 · news that leaves the story unchanged draws the panel the same once its microscope is laid out, so the page touches nothing (2.51)", async () => {
  const resized = { ...surveys, s: { ...survey.s, files: survey.s.files.map((file) => ({ ...file, lines: file.lines + 1 })) } };
  const unchanged: StoryPanel = { ...story, microscope: microscope(plan, resized) };
  const { draw, host } = page(unchanged);
  const before = renderStoryPanel(unchanged, undefined);
  await draw(undefined);
  assert.ok(host.querySelector(".scope-territory"), "the microscope's level laid out on the panel");
  assert.equal(renderStoryPanel(unchanged, undefined), before, "the panel's HTML is the same after its microscope was laid out");
});

test("4.55 · a capability whose code is one part opens on that part's parts, the capability named on the way; a dependency only the plan records ends at its gate; a level of many roads between its children draws no straight line between them, only its gates' roads", () => {
  const window = new Window();
  const one = microscope({
    story: "s", title: "Story s",
    capabilities: [{ id: "r", title: "The r", status: "healthy" }, { id: "q", title: "The q", status: "healthy" }],
    edges: [{ from: "r", to: "q" }],
    names: new Map([["s", "Story s"], ["r", "The r"], ["q", "The q"]]),
  }, { s: {
    files: ["src/r/lib/index.ts", "src/r/lib/one/index.ts", "src/r/lib/two/index.ts", "src/q/q.ts"].map((path) => ({ path, lines: 20, capability: path.startsWith("src/q") ? "q" : "r" })),
    parts: { capabilities: { r: [{ folder: "src/r/lib", files: ["src/r/lib/index.ts"], parts: [
      { folder: "src/r/lib/one", files: ["src/r/lib/one/index.ts"], parts: [] }, { folder: "src/r/lib/two", files: ["src/r/lib/two/index.ts"], parts: [] }] }] } },
  } });
  const host = window.document.createElement("div");
  host.innerHTML = scopeSection(one, "r");
  assert.equal(host.querySelector(".panel-microscope")?.getAttribute("data-scope-root"), "r:src/r/lib", "the one part's level is shown");
  assert.deepEqual([...host.querySelectorAll("[data-scope-child]")].map((child) => child.getAttribute("data-scope-child")), ["src/r/lib/one", "src/r/lib/two", "src/r/lib/index.ts"], "the part's own file sits loose beside its parts, named by its file, not by the part");
  const through = host.querySelector(".scope-through");
  assert.equal(through?.textContent, "The r", "the capability is named on the way down, not offered, since it would show this level again");
  assert.deepEqual(one.levels["r"]!.gates, [{ name: "The q", reaches: [] }], "a dependency the code does not show still has its gate");

  const many = Array.from({ length: 12 }, (_, k) => ({ id: `p${k}`, title: `p${k}`, lines: 10 }));
  const roads = many.flatMap((a, i) => many.slice(i + 1).map((b) => ({ from: a.id, to: b.id })));
  const drawn = (level: typeof roads) => {
    const shown = window.document.createElement("div") as unknown as HTMLElement;
    shown.innerHTML = scopeDrawing({ id: "m", path: ["s", "m"], titles: ["S", "M"], children: many, roads: level, gates: [{ name: "G", reaches: ["p0", "p5"] }] });
    return shown;
  };
  const lines = (shown: HTMLElement) => (shown.querySelector(".scope-roads")?.getAttribute("d") ?? "").split(/(?=M)/).filter((line) => line !== "");
  const post = (shown: HTMLElement) => shown.querySelector(".scope-gate")!.getAttribute("data-scope-post")!;
  const junction = (shown: HTMLElement, id: string) => { const each = shown.querySelector(`[data-scope-junction="${id}"]`)!; return `${each.getAttribute("cx")} ${each.getAttribute("cy")}`; };
  for (const among of [roads, roads.slice(0, 3), []]) {
    const shown = drawn(among);
    assert.deepEqual(lines(shown), [`M${post(shown)}L${junction(shown, "p0")}`, `M${post(shown)}L${junction(shown, "p5")}`], `${among.length} roads between children draw no straight line; the gate's two roads are drawn`);
  }
});

const LIB = "packages/library/src";
const OPENING: readonly (readonly [string, number])[] = [["factory.ts", 249], ["names.ts", 35], ["record-cache.ts", 240], ["record-schemas.ts", 110], ["schema-merged.ts", 44], ["schema.ts", 128], ["snapshot.ts", 240], ["storytree.ts", 610], ["switches.ts", 86], ["upgrades.ts", 64]];
const SHARED: readonly (readonly [string, number])[] = [["address.ts", 228], ["connection-error.ts", 105], ["outside-writer.ts", 139], ["reads.ts", 102], ["server.ts", 205], ["websocket.ts", 139], ["where.ts", 77]];
const SHARED_IMPORTS: readonly (readonly [string, string])[] = [
  ["address.ts", "connection-error.ts"], ["address.ts", "server.ts"], ["address.ts", "websocket.ts"],
  ["outside-writer.ts", "address.ts"], ["outside-writer.ts", "connection-error.ts"], ["outside-writer.ts", "server.ts"],
  ["server.ts", "connection-error.ts"], ["server.ts", "reads.ts"],
  ["websocket.ts", "connection-error.ts"], ["websocket.ts", "server.ts"],
  ["where.ts", "connection-error.ts"],
];
const nested = (() => {
  const planned = (id: string, title: string, status: AnnotatedCapability["status"], more: Partial<AnnotatedCapability> = {}): AnnotatedCapability => ({
    id, title, dependsOn: [], proposed: false, contracts: [], health: { reported: { state: "not-checked" }, verified: { state: "not-checked" } }, status, ...more,
  });
  const entry = `${LIB}/project/index.ts`;
  const open = OPENING.map(([name, lines]) => ({ path: `${LIB}/project/open/${name}`, lines, capability: "opening" }));
  const shared = SHARED.map(([name, lines]) => ({ path: `${LIB}/project/shared/${name}`, lines, capability: "shared" }));
  const records = [{ path: `${LIB}/records/index.ts`, lines: 24, capability: "records" }, { path: `${LIB}/records/store.ts`, lines: 318, capability: "records" }];
  const edge = (from: string, to: string, files: readonly (readonly [string, string])[]) => ({ story: "library", from, to, typeOnly: false, files: files.map(([a, b]) => ({ from: a, to: b, typeOnly: false })) });
  const storytree = `${LIB}/project/open/storytree.ts`, server = `${LIB}/project/shared/server.ts`, store = `${LIB}/records/store.ts`;
  const tree: AnnotatedTree = {
    stories: [
      {
        id: "library", title: "Library", description: "The library.", health: { reported: { state: "not-checked" }, verified: { state: "not-checked" } },
        capabilities: [
          planned("projects", "Projects", "healthy"),
          planned("opening", "Opening a project", "healthy", { parent: "projects", parkedOn: [{ arc: "arc-1", title: "Projects" }] }),
          planned("shared", "Shared library", "unhealthy", { parent: "projects" }),
          planned("records", "Records", "healthy"),
        ],
        edges: [{ id: "edge-1", from: "opening", to: "shared", contracts: [] }],
      },
      { id: "desktop", title: "Desktop", description: "The desktop.", health: { reported: { state: "not-checked" }, verified: { state: "not-checked" } }, capabilities: [planned("window", "Window", "healthy")] },
    ],
    arcs: [],
  };
  const surveys = {
    library: {
      files: [{ path: entry, lines: 17, capability: "projects" }, ...open, ...shared, ...records],
      imports: [
        ...SHARED_IMPORTS.map(([a, b]) => ({ from: `${LIB}/project/shared/${a}`, to: `${LIB}/project/shared/${b}` })),
        { from: entry, to: storytree }, { from: entry, to: server }, { from: entry, to: `${LIB}/records/index.ts` }, { from: storytree, to: server }, { from: storytree, to: store },
      ],
      edges: [
        edge("projects", "opening", [[entry, storytree]]),
        edge("projects", "shared", [[entry, server]]),
        edge("projects", "records", [[entry, `${LIB}/records/index.ts`]]),
        edge("opening", "shared", [[storytree, server]]),
        edge("opening", "records", [[storytree, store]]),
      ],
      parts: {
        capabilities: {
          opening: [{ folder: `${LIB}/project`, entry, files: open.map(({ path }) => path), parts: [] }],
          projects: [{ folder: `${LIB}/project`, entry, files: [entry], parts: [] }],
          records: [{ folder: `${LIB}/records`, entry: `${LIB}/records/index.ts`, files: records.map(({ path }) => path), parts: [] }],
          shared: [{ folder: `${LIB}/project`, entry, files: shared.map(({ path }) => path), parts: [] }],
        },
      },
    },
    desktop: {
      files: [{ path: "packages/desktop/src/window.ts", lines: 180, capability: "window" }],
      edges: [{ story: "library", from: "window", to: "shared", typeOnly: false, files: [{ from: "packages/desktop/src/window.ts", to: server, typeOnly: false }] }],
    },
  };
  return drillDown(tree, "library", workStates([]), [], surveys)!;
})();
const byName = (a: readonly unknown[], b: readonly unknown[]) => (String(a[0]) < String(b[0]) ? -1 : String(a[0]) > String(b[0]) ? 1 : 0);
const filesOf = (level: ScopeLevel) => level.children.map(({ title, lines, opens }) => [title, lines, opens]).sort(byName);

test("4.55 · a story whose capabilities nest reaches the microscope from drillDown with its parent links: the story level holds only its top capabilities, each sized by its family's lines, with roads and gates counted at the top capability holding each end; a parent's level holds its child capabilities and no folder node or entry file of theirs; a child's level runs story › parent › child and holds its files, not its parent's folder", () => {
  const levels = nested.microscope!.levels;
  assert.deepEqual(levels["library"]!.children, [
    { id: "projects", title: "Projects", lines: 17 + 1806 + 995, opens: "projects", word: "healthy" },
    { id: "records", title: "Records", lines: 342, opens: "records", word: "healthy" },
  ]);
  assert.deepEqual(levels["library"]!.roads, [{ from: "projects", to: "records" }], "a road inside one family is not drawn at the story level, and one leaving it starts at its top capability");
  assert.deepEqual(levels["library"]!.gates, [{ name: "Desktop", reaches: ["projects"] }]);

  assert.deepEqual(levels["projects"]!.children, [
    { id: "opening", title: "Opening a project", lines: 1806, opens: "opening", word: "healthy", parked: true },
    { id: "shared", title: "Shared library", lines: 995, opens: "shared", word: "unhealthy" },
  ]);

  const shared = levels["shared"]!;
  assert.deepEqual(shared.path, ["library", "projects", "shared"]);
  assert.deepEqual(shared.titles, ["Library", "Projects", "Shared library"]);
  assert.deepEqual(filesOf(shared), SHARED.map(([name, lines]) => [name, lines, undefined]).sort(byName));
  const named = new Map(shared.children.map(({ id, title }) => [id, title]));
  assert.deepEqual(shared.roads.map(({ from, to }) => `${named.get(from)} > ${named.get(to)}`).sort(), SHARED_IMPORTS.map(([a, b]) => `${a} > ${b}`).sort());
  assert.deepEqual(levels["opening"]!.path, ["library", "projects", "opening"]);
  assert.deepEqual(filesOf(levels["opening"]!), OPENING.map(([name, lines]) => [name, lines, undefined]).sort(byName));
});

test("4.55 · a part with no parts of its own and two or more files opens to one child per file, named and sized by it", () => {
  const levels = nested.microscope!.levels;
  const [part] = levels["records"]!.children;
  assert.equal(part?.title, "records");
  assert.ok(part?.opens !== undefined, "the records folder opens");
  assert.deepEqual(filesOf(levels[part.opens]!), [["index.ts", 24, undefined], ["store.ts", 318, undefined]]);
});

test("4.55 · in the panel, a parent capability's microscope offers its child capabilities to pick, each coloured by its own word; a child's crumbs pick the capabilities above it; a child whose files sit in its parent's entry folder shows its files", async () => {
  const { draw, section, shown, trail } = page(nested);
  const titled = () => [...section().querySelectorAll("[data-scope-child]")].map((child) => child.querySelector("title")?.textContent).sort();

  await draw(undefined);
  assert.deepEqual(shown(), ["projects", "records"]);

  await draw("projects");
  assert.deepEqual(shown(), ["opening", "shared"]);
  assert.deepEqual(trail(), ["Library", "Projects"]);
  const child = (id: string) => section().querySelector(`[data-scope-child="${id}"]`)!;
  assert.equal(child("opening").getAttribute("data-pick-capability"), "opening");
  assert.equal(child("shared").getAttribute("data-pick-capability"), "shared");
  assert.equal(child("opening").getAttribute("fill"), PARKED_FILL.colour);
  assert.equal(child("shared").getAttribute("fill"), WORD_FILL.unhealthy.colour);

  await draw("shared");
  assert.deepEqual(trail(), ["Library", "Projects", "Shared library"]);
  assert.equal(section().querySelector('.scope-trail [data-pick-capability="projects"]')?.textContent, "Projects");
  assert.deepEqual(titled(), SHARED.map(([name]) => name).sort());

  await draw("records");
  assert.deepEqual(titled(), ["index.ts", "store.ts"]);
});

test("4.55 · a level with children is drawn as a pending land until it is laid out and then as its territories, and a level with no children is never pending", () => {
  const window = new Window();
  const drawnAs = (level: ScopeLevel, later: boolean) => {
    const host = window.document.createElement("div") as unknown as HTMLElement;
    host.innerHTML = scopeDrawing(level, later);
    return host;
  };
  const crowd = ["u", "v", "w"].map((id) => ({ id: `late-${id}`, title: `Late ${id}`, lines: 30 }));
  const level: ScopeLevel = { id: "late", path: ["late-story", "late"], titles: ["Late story", "Late"], children: crowd, roads: [{ from: "late-u", to: "late-v" }], gates: [] };

  assert.ok(drawnAs(level, true).querySelector("[data-scope-pending]") !== null, "not yet laid out: drawn pending");
  assert.equal(drawnAs(level, true).querySelectorAll("[data-scope-child]").length, 0, "and no territory yet");
  assert.equal(drawnAs(level, false).querySelectorAll("[data-scope-child]").length, 3, "drawn in full it lays out");
  const later = drawnAs(level, true);
  assert.ok(later.querySelector("[data-scope-pending]") === null, "laid out: no longer pending");
  assert.equal(later.querySelectorAll("[data-scope-child]").length, 3);

  const empty = drawnAs({ ...level, id: "empty", path: ["late-story", "empty"], children: [], roads: [] }, true);
  assert.ok(empty.querySelector("[data-scope-pending]") === null, "a level with nothing to lay out is not pending");
  assert.ok(empty.querySelector("circle.scope-territory") !== null, "it draws its land whole");
});
