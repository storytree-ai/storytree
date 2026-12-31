import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import type { StoryPanel } from "@storytree/forest";
import type { ProjectMap } from "@storytree/map-renderer/project-map";
import { storyPanel } from "@storytree/map-renderer/story-panel";

import { page, settled, story, tree } from "./testing/page-fixture.js";

type AnnotatedTree = Parameters<ProjectMap["takeTree"]>[1];

test("13.11 · teaching cards hear whether the project on show is the factory and whether its Library is on, and each card is placed beside its target", async (t) => {
  const islands = [{ story: story.id, x: 10, y: 20, visible: true, box: { left: 0, top: 10, right: 20, bottom: 30 } }, { story: "story_unboxed", x: 1, y: 2, visible: true },
    { story: "story_behind", x: 40, y: 50, visible: false, box: { left: 30, top: 40, right: 50, bottom: 60 } }, { story: "story_near", x: 70, y: 80, visible: true, box: { left: 60, top: 70, right: 80, bottom: 90 } }];
  const on = page(t, {
    projectSelection: async () => ({ projects: ["site"], current: "site", factory: { place: "factory", product: undefined } }),
    globe: () => ({ islands: () => islands, notes: () => [{ note: "note_1", x: 5, y: 6, visible: false }] }),
  });
  await settled();
  on.land();
  assert.deepEqual(on.last().teaching, [{ factory: true, library: true }]);
  const off = page(t, { readSurfaces: async () => ({ ok: true, value: [{ id: "library", on: false, settings: [] }] as never }) });
  await settled();
  off.land();
  assert.deepEqual(off.last().teaching.map(heard => heard.library), [false], "a map whose Library is switched off says so to its cards");
  assert.equal(off.page.libraryOn(), false, "and to Help's journal");
  assert.equal(on.page.libraryOn(), true);
  assert.equal(page(t, { readSurfaces: () => new Promise(() => {}) }).page.libraryOn(), true, "on until the surfaces are read");

  const locate = on.last().locate!;
  assert.deepEqual(locate({ kind: "capability", story: story.id }), { x: 10, y: 20, visible: true, box: { left: 0, top: 10, right: 20, bottom: 30 } }, "with its island's box, which the card keeps clear of");
  assert.deepEqual(locate({ kind: "story", story: "story_unboxed" }), { x: 1, y: 2, visible: true }, "an island the globe gives no box for has none");
  assert.deepEqual(locate({ kind: "note", note: "note_1" }), { x: 5, y: 6, visible: false });
  assert.equal(locate({ kind: "switch" }), undefined, "no factory tab on show");
  const tab = on.document.createElement("button");
  tab.className = "app-factory";
  tab.getBoundingClientRect = () => ({ left: 100, right: 140, top: 4, width: 40, height: 40 }) as DOMRect;
  const arcs = on.document.createElement("div");
  arcs.innerHTML = '<button data-rail-tab="arcs"></button>';
  arcs.querySelector<HTMLElement>('[data-rail-tab="arcs"]')!.getBoundingClientRect = () => ({ left: 8, right: 300, top: 48, width: 292, height: 48 }) as DOMRect;
  on.document.body.append(tab, arcs);
  on.content.querySelector(".side-rail")?.remove();
  assert.deepEqual(locate({ kind: "switch" }), { x: 140, y: 24, visible: true });
  assert.deepEqual(locate({ kind: "question" }), { x: 300, y: 72, visible: true }, "at the right of the rail's Arcs tab");
  assert.equal(locate({ kind: "map" }), undefined);
  assert.deepEqual(on.last().islands!(), [{ left: 0, top: 10, right: 20, bottom: 30 }, { left: 60, top: 70, right: 80, bottom: 90 }],
    "every island on show with a box, which a card covers as little of as it can; not one round the back of the globe");

  const reading = on.last().readingNear!;
  const boxed = (element: HTMLElement, box: { left: number; top: number; right: number; bottom: number }) => {
    element.getBoundingClientRect = () => ({ ...box, width: box.right - box.left, height: box.bottom - box.top }) as DOMRect;
    on.document.body.append(element);
    return element;
  };
  const plate = (attribute: string, id: string, left: number) => {
    const element = on.document.createElement("div");
    element.className = "planet-nameplate";
    element.setAttribute(attribute, id);
    return boxed(element, { left, top: 30, right: left + 50, bottom: 50 });
  };
  plate("data-story-id", story.id, 0); plate("data-story-id", "story_other", 100); plate("data-capability-id", "cap_a", 200);
  const shut = on.document.createElement("aside");
  shut.className = "story-panel";
  shut.hidden = true;
  boxed(shut, { left: 500, top: 12, right: 900, bottom: 588 });
  assert.deepEqual(reading({ kind: "capability", story: story.id, capability: "cap_a" }).map(box => box.left), [100, 0, 200], "the switcher, and its story's and capability's nameplates, not another's");
  shut.hidden = false;
  assert.deepEqual(reading({ kind: "arc" }).map(box => box.left), [100, 500], "the story panel once it is open");
  const views = on.document.createElement("div");
  views.className = "forest-views";
  boxed(views, { left: 600, top: 60, right: 760, bottom: 90 });
  assert.deepEqual(reading({ kind: "arc" }).map(box => box.left), [100, 500, 600], "the project switcher and the Stories/Library switch");
  assert.deepEqual(reading({ kind: "switch" }).map(box => box.left), [100, 500, 600], "the factory's card too, beside the switcher, never on it");
  const gear = on.document.createElement("button");
  gear.className = "app-gear";
  boxed(gear, { left: 1400, top: 4, right: 1436, bottom: 40 });
  assert.deepEqual(reading({ kind: "arc" }).map(box => box.left), [100, 500, 600, 1400], "the bar's gear, which a card never covers");
});

test("13.11 · a card about the map keeps off the whole rail; a card about the plan keeps off its tabs and what its panel shows, down to the last line drawn", async (t) => {
  const on = page(t);
  await settled();
  on.land();
  const reading = on.last().readingNear!;
  on.content.querySelector(".side-rail")?.remove();
  const rail = on.document.createElement("aside");
  rail.className = "side-rail";
  rail.innerHTML = `<div class="side-rail-tabs"><button>Sessions</button><button data-rail-tab="arcs">Arcs<span hidden></span></button></div>`
    + `<div class="side-rail-panel" hidden><p>a session</p></div><div class="side-rail-panel"><div class="fills"><div class="scopes"><button>Active</button></div><p>No active arcs.</p><span class="gone"></span></div></div>`;
  on.document.body.append(rail);
  const boxed = (selector: string, box: { left: number; top: number; right: number; bottom: number }) => {
    rail.querySelector<HTMLElement>(selector)!.getBoundingClientRect = () => ({ ...box, width: box.right - box.left, height: box.bottom - box.top }) as DOMRect;
  };
  rail.getBoundingClientRect = () => ({ left: 0, top: 48, right: 432, bottom: 960, width: 432, height: 912 }) as DOMRect;
  boxed(".side-rail-tabs", { left: 0, top: 48, right: 432, bottom: 88 });
  boxed(".side-rail-panel:not([hidden])", { left: 0, top: 88, right: 432, bottom: 960 });
  boxed(".fills", { left: 0, top: 88, right: 432, bottom: 960 });
  boxed(".scopes button", { left: 18, top: 94, right: 72, bottom: 114 });
  boxed(".side-rail-panel:not([hidden]) p", { left: 18, top: 136, right: 120, bottom: 156 });
  assert.deepEqual(reading({ kind: "story", story: story.id }), [{ left: 0, top: 48, right: 432, bottom: 960 }], "the rail, all of it, beside the map a story's card explains");
  assert.deepEqual(reading({ kind: "arc" }), [{ left: 0, top: 48, right: 432, bottom: 156 }], "the plan's card: the tabs and the panel down to its last line, not its empty rest, nor the hidden tab's panel");
  assert.deepEqual(reading({ kind: "question" }), [{ left: 0, top: 48, right: 432, bottom: 156 }]);
  rail.getBoundingClientRect = () => ({ left: 0, top: 48, right: 0, bottom: 960, width: 0, height: 912 }) as DOMRect;
  assert.deepEqual(reading({ kind: "story", story: story.id }), [], "a collapsed rail is not read");
  assert.deepEqual(reading({ kind: "arc" }), []);
});

test("13.12 · each start mark is sent once, and what the forest drew joins the page's census", async (t) => {
  const on = page(t);
  await settled();
  on.body.dataset.drew = JSON.stringify({ arcs: ["arc_1"] });
  const project = on.last();
  await project.timed!.read();
  await project.timed!.read();
  on.land();
  on.land();
  await settled();
  assert.deepEqual(on.marks.sort(), ["forest first fresh draw", "kept reading read end", "kept reading read start"]);
  const drew = JSON.parse(on.body.dataset.drew!) as Record<string, unknown>;
  assert.deepEqual(drew.arcs, ["arc_1"], "another surface's reading stays");
  assert.equal(drew.surface, "forest");
  assert.ok(Array.isArray(drew.stories) && drew.stories.includes(story.id));
});

test("13.14 · the sessions list and the arcs each mount in their tab of one left rail, Arcs on show at first, the tab chosen kept per project, and the Arcs tab badges what waits on the owner", async (t) => {
  const on = page(t);
  await settled();
  const rail = () => on.content.querySelector<HTMLElement>(".side-rail")!;
  const tabs = () => [...rail().querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const shown = () => tabs().filter((tab) => tab.getAttribute("aria-selected") === "true").map((tab) => tab.dataset.railTab);
  assert.ok(on.content.firstElementChild === rail(), "the rail leads the page, down its left");
  assert.deepEqual(tabs().map((tab) => tab.textContent), ["Sessions", "Arcs"]);
  assert.deepEqual(shown(), ["arcs"], "a project with no tab kept opens on Arcs");
  on.heard();
  const first = on.last();
  assert.ok(first.hosts.arcs === rail().querySelector("#rail-arcs"), "the arcs mount in their tab");
  assert.ok(first.hosts.sessions === rail().querySelector("#rail-sessions"), "the sessions list mounts in its tab");
  assert.equal(first.hosts.sessions!.hidden, true);

  const badge = () => rail().querySelector<HTMLElement>("[data-rail-badge]")!;
  assert.equal(badge().hidden, true);
  first.waiting!(3);
  assert.equal(badge().hidden, false);
  assert.equal(badge().textContent, "?3", "the lanes' question mark before the count");
  assert.equal(badge().firstElementChild?.textContent, "?");
  assert.equal(badge().firstElementChild?.getAttribute("aria-hidden"), "true", "the mark is seen, not read out beside the label");
  assert.equal(tabs()[1]!.getAttribute("aria-label"), "Arcs, 3 waiting on you");
  first.waiting!(0);
  assert.equal(badge().hidden, true, "nothing waiting, no badge");

  assert.equal(rail().dataset.surfaceId, "arcs", "the rail is the surface of the tab on show");
  tabs()[0]!.click();
  assert.deepEqual(shown(), ["sessions"]);
  assert.equal(rail().dataset.surfaceId, "sessions");
  assert.equal(first.hosts.sessions!.hidden, false);
  assert.equal(first.hosts.arcs!.hidden, true);
  tabs()[0]!.dispatchEvent(new (on.document.defaultView as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.deepEqual(shown(), ["arcs"], "the arrow keys move between the tabs");
  tabs()[0]!.click();

  await on.page.surfacesChanged();
  assert.deepEqual(shown(), ["sessions"], "drawn again, the project keeps the tab chosen");
  assert.equal(on.content.querySelectorAll(".side-rail").length, 1, "the old drawing's rail is let go");
  on.choose({ projects: ["site", "shop"], current: "shop" });
  await on.page.refresh();
  assert.deepEqual(shown(), ["arcs"], "another project keeps its own");

  on.surfaces({ ok: true, value: [{ id: "arcs", on: false, settings: [] }] as never });
  await on.page.surfacesChanged();
  assert.deepEqual(tabs().map((tab) => tab.dataset.railTab), ["sessions"], "a surface switched off has no tab");
  assert.deepEqual(shown(), ["sessions"]);
  on.surfaces({ ok: true, value: [{ id: "arcs", on: false, settings: [] }, { id: "sessions", on: false, settings: [] }] as never });
  await on.page.surfacesChanged();
  assert.ok(on.content.querySelector(".side-rail") === null, "with both off there is no rail");
});

test("13.16 · the arcs mount once the forest has asked its first tree read, at its first news or its first failed read, so their drawing never holds that read back", async (t) => {
  const on = page(t);
  await settled();
  const project = on.last();
  assert.ok(project.reading !== undefined, "the forest's reading has started");
  assert.ok(project.hosts.arcs === undefined, "nothing mounts the arcs while the forest's first read is on the way");
  on.heard();
  await settled();
  assert.deepEqual(project.events, ["tree asked", "arcs mounted"], "the forest asks its tree before the arcs draw");
  assert.ok(project.hosts.arcs === on.content.querySelector("#rail-arcs"), "the arcs mount in their tab");
  on.heard();
  await settled();
  assert.deepEqual(project.mounted.filter((id) => id === "arcs"), ["arcs"], "later news mounts nothing again");

  const failing = page(t);
  await settled();
  failing.readFailed(new Error("the library is away"));
  await settled();
  assert.deepEqual(failing.last().mounted.filter((id) => id === "arcs"), ["arcs"], "a first read that fails mounts the arcs, which keep their own reading");

  const left = page(t);
  await settled();
  const site = left.last();
  left.choose({ projects: ["site", "shop"], current: "shop" });
  await left.page.refresh();
  assert.notEqual(left.last(), site, "another project is on show");
  left.heard(site);
  await settled();
  assert.ok(site.hosts.arcs === undefined, "news reaching a project the user has left mounts no arcs in it");
});

test("13.22 · the arc opened in the Arcs tab rings its open work on the map, and closing it rings none", async (t) => {
  const on = page(t);
  await settled();
  on.heard();
  await settled();
  const project = on.last();
  project.opened!(["cap_a", "cap_b"], ["contract_a"]);
  project.opened!(undefined, undefined);
  assert.deepEqual(project.view.circled, [["cap_a", "cap_b"], undefined]);
  assert.deepEqual(project.view.circledContracts, [["contract_a"], undefined], "the contracts its open work links, whose edges' gates the map rings");
});

test("13.22 · after the arcs tell the page an arc opened, the body's rings read drawing until the map's view has drawn them, then drawn, and a later opening keeps it drawing for the later one", async (t) => {
  const on = page(t);
  await settled();
  on.heard();
  await settled();
  const project = on.last();
  const asked: { resolve(): void; circled: number }[] = [];
  project.view.drawn = () => new Promise<void>((resolve) => { asked.push({ resolve, circled: project.view.circled.length }); });
  project.opened!(["cap_a"], ["contract_a"]);
  assert.equal(on.body.dataset.rings, "drawing");
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.circled, 1, "the map is asked once the circle is made");
  asked[0]!.resolve();
  await settled();
  assert.equal(on.body.dataset.rings, "drawn");

  project.opened!(["cap_b"], ["contract_b"]);
  assert.equal(on.body.dataset.rings, "drawing", "a new opening is being drawn");
  project.opened!(["cap_c"], ["contract_c"]);
  asked[1]!.resolve();
  await settled();
  assert.equal(on.body.dataset.rings, "drawing", "the earlier opening's drawing does not say the later one is drawn");
  asked[2]!.resolve();
  await settled();
  assert.equal(on.body.dataset.rings, "drawn");
});

test("13.26 · a click on an open-work row of the story panel puts the Arcs tab on show and asks the arcs to open that increment", async (t) => {
  const on = page(t);
  await settled();
  on.heard();
  await settled();
  const project = on.last();
  on.content.querySelector<HTMLButtonElement>('[data-rail-tab="sessions"]')!.click();
  const panel = on.content.querySelector<HTMLElement>(".story-panel")!;
  panel.insertAdjacentHTML("beforeend", `<button type="button" data-open-increment="inc-1">Build it</button>`);
  panel.querySelector<HTMLButtonElement>("[data-open-increment]")!.click();
  assert.equal(on.content.querySelector('[data-rail-tab="arcs"]')!.getAttribute("aria-selected"), "true", "the Arcs tab is on show");
  assert.deepEqual(project.increments, ["inc-1"], "and the arcs open the increment");
});

test("13.25 · while a project's forest is on show the page mounts CI health's figures in the rail's lower section, none over the map, stops them when the project changes, and a teaching card keeps clear of them", async (t) => {
  const on = page(t);
  await settled();
  const site = on.last();
  assert.ok(site.mounted.includes("ci-times"));
  const host = site.hosts.ciTimes!;
  const lower = on.content.querySelector<HTMLElement>(".side-rail > .side-rail-lower");
  assert.ok(lower !== null, "the rail has a lower section");
  assert.ok(host.parentElement === lower, "the figures sit in the rail's lower section");
  assert.equal(on.content.querySelectorAll(":scope > .ci-times").length, 0, "none floats over the map");
  assert.ok(host.classList.contains("ci-times"));

  assert.equal(host.hidden, true, "hidden until the figures have a reading to show");
  host.getBoundingClientRect = () => ({ left: 12, top: 700, right: 260, bottom: 780, width: 248, height: 80 }) as DOMRect;
  host.hidden = false;
  on.land();
  assert.deepEqual(site.readingNear!({ kind: "arc" }).map((box) => box.left), [12], "a card keeps clear of the figures");
  host.hidden = true;
  assert.deepEqual(site.readingNear!({ kind: "arc" }), [], "but not of figures not on show");

  on.choose({ projects: ["site", "shop"], current: "shop" });
  await on.page.refresh();
  await settled();
  assert.ok(site.stopped.includes("ci-times"), "the left project's figures are stopped");
  assert.equal(host.isConnected, false);
  assert.ok(on.last().mounted.includes("ci-times"));
});

test("13.25 · with neither the sessions nor the arcs surface on there is no rail and the figures are not mounted", async (t) => {
  const on = page(t, { readSurfaces: async () => ({ ok: true, value: [{ id: "arcs", on: false, settings: [] }, { id: "sessions", on: false, settings: [] }] as never }) });
  await settled();
  const site = on.last();
  assert.ok(on.content.querySelector(".side-rail") === null, "no rail");
  assert.equal(site.mounted.includes("ci-times"), false);
  assert.equal(site.hosts.ciTimes, undefined);
  assert.ok(on.content.querySelector(".ci-times") === null, "nothing of them over the map either");
});

test("13.30 · a store picked on the map is marked as the page's selection and opens its panel in the story panel's slot, drawn with the plan the page last read, and the panel's close deselects it on the map", async (t) => {
  const on = page(t);
  await settled();
  const shop = { address: "postgres://db/shop" };
  const [first, ...rest] = tree.stories;
  const linked: AnnotatedTree = { ...tree, stories: [{ ...first!, capabilities: first!.capabilities.map((capability, k) => k === 0 ? { ...capability, storeLinks: [{ store: shop.address, table: "orders", direction: "read" as const, cites: ["src/orders.ts:3"] }] } : capability) }, ...rest] };
  on.land(undefined, linked);
  const project = on.last();
  assert.deepEqual((project.view.scene as { stores?: { address: string }[] }).stores?.map(({ address }) => address), [shop.address], "the store is drawn");

  project.view.onSelect({ kind: "store", id: shop.address });
  const panel = on.content.querySelector<HTMLElement>(".story-panel")!;
  assert.equal(panel.hidden, false);
  assert.equal(panel.querySelector("h2")?.textContent, shop.address, "the store's panel is on show");
  assert.equal(panel.querySelector(".store-plan")?.textContent, tree.stories.map((story) => story.id).join(" "), "its panel is drawn with the plan the page last read");
  assert.equal(on.body.dataset.selected, undefined, "no story is selected with it");
  assert.equal(on.body.dataset.store, shop.address, "the store is marked as the page's selection");
  on.land(undefined, linked);
  assert.equal(panel.querySelector("h2")?.textContent, shop.address, "a redraw keeps it");
  const before = project.view.selected.length;
  panel.querySelector<HTMLButtonElement>(".panel-close")!.click();
  assert.deepEqual(project.view.selected.slice(before), [undefined], "its close deselects");
  project.view.onSelect(undefined);
  assert.equal(panel.hidden, true);
});

function panelSetup() {
  const window = new Window();
  const document = window.document;
  const host = document.createElement("aside") as unknown as HTMLElement;
  const body = document.createElement("div") as unknown as HTMLElement;
  document.body.appendChild(host as never);
  body.dataset.selected = "s";
  let title = "one";
  const writes: string[] = [];
  const opened: string[] = [];
  let proto: object | null = host;
  let set: PropertyDescriptor | undefined;
  while (set === undefined && proto !== null) { set = Object.getOwnPropertyDescriptor(proto, "innerHTML"); proto = Object.getPrototypeOf(proto); }
  assert.ok(set);
  Object.defineProperty(host, "innerHTML", { get: () => set!.get!.call(host), set: (v: string) => { writes.push(v); set!.set!.call(host, v); } });
  const fold = (kind: string, inner: string) => `<div class="panel-fold" data-fold="${kind}"><button class="panel-handle" aria-expanded="false">${kind}</button><div class="panel-fold-body" hidden>${inner}</div></div>`;
  const view = storyPanel(host, {
    body,
    drill: () => ({ story: "s", title, description: "", capabilities: [] }) as unknown as StoryPanel,
    store: () => undefined,
    render: () => `<h2>${title}</h2>${fold("contracts", `<ul><li data-contract-id="k1">${fold("contract", "k1 body")}</li></ul>`)}`,
    folds: (panel) => {
      for (const handle of panel.querySelectorAll<HTMLElement>('[data-fold="contracts"] > .panel-handle')) { handle.setAttribute("aria-expanded", "true"); (handle.nextElementSibling as HTMLElement).hidden = false; }
    },
    libraryCard: (panel) => { panel.replaceChildren(); panel.append(document.createElement("article") as never); return () => {}; },
    deselect: () => {},
    openIncrement: (id) => { opened.push(id); },
  });
  return { host, body, view, writes, opened, change: (next: string) => { title = next; } };
}

test("13.26 · a click on an open-work row's button, or on what it holds, opens its increment", () => {
  const { host, view, opened } = panelSetup();
  view.show();
  host.insertAdjacentHTML("beforeend", `<ol><li><button type="button" data-open-increment="inc-1">Build it <span>(in progress)</span></button></li></ol>`);
  host.querySelector<HTMLElement>("[data-open-increment] span")!.click();
  host.querySelector<HTMLElement>("h2")!.click();
  assert.deepEqual(opened, ["inc-1"], "only the row's button opens anything");
});
