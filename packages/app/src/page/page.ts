import { drawingOf, drillDown, forestDrawn, forestScene, linkedStores, storyNodes, type ForestReadingOptions, type ForestScene, type KeptDrawing, type StoryPanel } from "@storytree/forest";
import type { AnnotatedTree, SharedStore } from "@storytree/library";

import { followProjects, type ProjectSelection } from "../projects/follow.js";
import { surfaceOn, surfaceSetting, type SurfacesResult } from "../surfaces/bridge.js";
import { renderNoProjects } from "../view/render.js";
import { drawnIslands, locateTarget, readingNear, type Box, type CardTarget, type IslandsAndNotes, type Place } from "./locate.js";
import { mountRail, type Rail, type RailTab } from "./rail.js";
import { pageStatus } from "./status.js";
import { storyPanel, type StoryPanelView } from "@storytree/map-renderer/story-panel";

type PageReading = NonNullable<ForestReadingOptions["reading"]>;
type News = Parameters<ForestReadingOptions["onTree"]>[1];
type Survey = NonNullable<Parameters<typeof forestScene>[3]>;
type PartStates = Parameters<typeof forestScene>[2];
type Held = ReturnType<PageReading["held"]>;
type Changes = Held["changes"];

export type ForestSelection = { kind: "story"; id: string; capability?: string; gate?: readonly [string, string] } | { kind: "note"; id: string } | { kind: "store"; id: string } | undefined;

export interface ForestGlobe {
  show(scene: ForestScene, places: ReadonlyMap<string, number>): void;
  drawn(): Promise<void>;
  select(story: string | undefined): void;
  circle(capabilities: readonly string[] | undefined, contracts?: readonly string[] | undefined): void;
  dispose(): void;
}

export type TimedRead = <K extends { read(): Promise<unknown> }>(kept: K) => K;

export interface ProjectParts<View extends ForestGlobe = ForestGlobe> {
  page: PageReading;
  states: PartStates & { add(lines: News["lines"]): void };
  kept: { read(): AnnotatedTree | undefined; write(tree: AnnotatedTree): void };
  drawing: { read(): KeptDrawing | undefined; write(drawing: ReturnType<typeof drawingOf>): void };
  arcs(host: HTMLElement, on: { onFreshDraw(): void; onWaiting(count: number): void; onOpened(capabilities: readonly string[] | undefined, contracts: readonly string[] | undefined): void; startAfter: PromiseLike<void> }): { stop(): void; openIncrement(id: string): void };
  openView(holder: HTMLElement, onSelect: (selection: ForestSelection) => void, options: { library: boolean; opening: string | undefined }): Promise<View>;
  sessions(view: View, host: HTMLElement): { stop(): void };
  ciTimes(host: HTMLElement): { stop(): void };
  take(changes: Changes, lines: News["lines"]): void;
  libraryCard(panel: HTMLElement, onClose: () => void): () => void;
  teaching(locate: (target: CardTarget) => Place | undefined, reading: (target: CardTarget) => Box[], islands: () => Box[]): { take(reading: { tree: AnnotatedTree; changes: Changes; lines: Held["lines"]; factory: boolean; library: boolean }): void; stop(): void };
  plugins(on: (surface: string) => boolean): Promise<{ stop(): void; failed: readonly { surface: string; why: string }[] }>;
  reading(options: Pick<ForestReadingOptions, "onTree" | "onError" | "onSettled" | "survey">): { stop(): void };
  renderPanel(drilled: StoryPanel, selected: string | undefined, options: { details: boolean; gate: readonly [string, string] | undefined; open: readonly string[] | undefined }): string;
  renderStore(store: SharedStore, tree: AnnotatedTree | undefined): string;
  foldPanel(panel: HTMLElement): void;
}

export interface PageParts<View extends ForestGlobe = ForestGlobe> {
  document: Document;
  content: HTMLElement;
  problem: string | null;
  waiting: string | null;
  menu: { update(selection: ProjectSelection): void };
  projectSelection(): Promise<ProjectSelection>;
  readSurfaces(): Promise<SurfacesResult>;
  startMark(name: string): Promise<unknown>;
  failed(what: string, error: unknown): void;
  answered(): void;
  project(name: string, timed: TimedRead): ProjectParts<View>;
  globe(): IslandsAndNotes | undefined;
  pluginViews: number;
}

export interface ProjectPage {
  libraryOn(): boolean;
  refresh(redraw?: boolean): Promise<void>;
  surfacesChanged(): Promise<void>;
  choiceFailed(error: unknown): void;
  stop(): void;
}

interface Showing {
  page?: PageReading;
  reading?: { stop(): void };
  view?: ForestGlobe;
  arcs?: { stop(): void; openIncrement(id: string): void };
  sessions?: { stop(): void };
  ciTimes?: { stop(): void };
  rail?: Rail;
  panel?: StoryPanelView;
  teaching?: { take: ReturnType<ProjectParts["teaching"]>["take"]; stop(): void };
  plugins?: { stop(): void };
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

type Surfaces = Extract<SurfacesResult, { ok: true }>["value"];

interface Context<View extends ForestGlobe> {
  parts: PageParts<View>;
  document: Document;
  content: HTMLElement;
  body: HTMLElement;
  status: ReturnType<typeof pageStatus>;
  marked: Set<string>;
  showing?: Showing | undefined;
  current?: string | undefined;
  onFactory: boolean;
  libraryOn: boolean;
  following?: ReturnType<typeof followProjects>;
}

interface Drawn {
  tree?: AnnotatedTree;
  surveyed: Survey;
  opened?: readonly string[] | undefined;
}

interface Base<View extends ForestGlobe> {
  c: Context<View>;
  name: string;
  mine: Showing;
  project: ProjectParts<View>;
  page: PageReading;
  surfaces: Surfaces;
  rail: Rail | undefined;
  panelHost: HTMLElement;
  drawn: Drawn;
  started(): void;
  startAfter: Promise<void>;
}

interface Scope<View extends ForestGlobe> extends Base<View> {
  panel: StoryPanelView;
}

const historyOf = (s: Base<ForestGlobe>): Changes => s.page.held().changes;

function startMark<View extends ForestGlobe>(c: Context<View>, name: string): void {
  if (c.marked.has(name)) return;
  c.marked.add(name);
  void c.parts.startMark(name).catch((error: unknown) => c.parts.failed(`the start mark "${name}" could not be sent`, error));
}

function timedRead<View extends ForestGlobe>(c: Context<View>): TimedRead {
  return (kept) => ({
    ...kept,
    read: async () => {
      startMark(c, "kept reading read start");
      try { return await kept.read(); } finally { startMark(c, "kept reading read end"); }
    },
  });
}

function stopShowing<View extends ForestGlobe>(c: Context<View>): void {
  const showing = c.showing;
  showing?.plugins?.stop();
  showing?.teaching?.stop();
  showing?.panel?.stop();
  showing?.arcs?.stop();
  showing?.reading?.stop();
  showing?.sessions?.stop();
  showing?.ciTimes?.stop();
  showing?.page?.stop();
  showing?.rail?.stop();
  showing?.view?.dispose();
  c.showing = undefined;
  c.status.showFreshness(undefined);
  c.status.showReadError(undefined);
  delete c.body.dataset.surface;
  delete c.body.dataset.note;
}

function showMessage<View extends ForestGlobe>(c: Context<View>, state: string, heading: string, text: string): void {
  stopShowing(c);
  c.status.showMessage(state, heading, text);
}

async function showSelection<View extends ForestGlobe>(c: Context<View>, { current: name, projects, factory }: ProjectSelection): Promise<void> {
  const { body, status } = c;
  c.parts.menu.update({ projects, current: name, ...(factory === undefined ? {} : { factory }) });
  c.onFactory = factory?.place === "factory";
  if (name === undefined) {
    c.current = undefined;
    stopShowing(c);
    status.showProgress(false);
    delete body.dataset.project;
    delete body.dataset.drew;
    delete body.dataset.selected;
    c.content.innerHTML = renderNoProjects();
    return status.setState("empty");
  }
  if (name === c.current && c.showing !== undefined) return;
  c.current = name;
  stopShowing(c);
  status.setState("loading");
  body.dataset.project = name;
  delete body.dataset.drew;
  delete body.dataset.selected;
  if (!projects.includes(name)) {
    return showMessage(c, "missing", `There is no project called “${name}”`, "Pick a project from the project list in the top-left corner.");
  }
  c.document.title = `${name} · storytree 0.3`;
  await showForest(c, name);
}

async function readSurfaces<View extends ForestGlobe>(c: Context<View>): Promise<Surfaces> {
  const read = await c.parts.readSurfaces().catch((error: unknown) => ({ ok: false as const, error: messageOf(error) }));
  if (read?.ok === false) c.parts.failed("the surfaces could not be read, so every surface is on", read.error);
  return read?.ok === true ? read.value : [];
}

function mountHosts<View extends ForestGlobe>(c: Context<View>): { holder: HTMLElement; panelHost: HTMLElement } {
  const holder = c.document.createElement("div");
  holder.className = "forest";
  const panelHost = c.document.createElement("aside");
  panelHost.className = "story-panel";
  panelHost.hidden = true;
  c.content.replaceChildren(holder, panelHost);
  c.body.dataset.surface = "forest";
  return { holder, panelHost };
}

function openPanel<View extends ForestGlobe>(s: Base<View>): StoryPanelView {
  const { c, project, drawn, rail, mine } = s;
  const withDetails = surfaceOn(s.surfaces, "capability-details");
  return storyPanel(s.panelHost, {
    body: c.body,
    drill: (story) => drawn.tree === undefined ? undefined : drillDown(drawn.tree, story, project.states, historyOf(s), drawn.surveyed),
    render: (drilled, selected, gate) => project.renderPanel(drilled, selected, { details: withDetails, gate, open: drawn.opened }),
    store: (address) => { const store = drawn.tree === undefined ? undefined : linkedStores(drawn.tree.stories).find((each) => each.address === address); return store === undefined ? undefined : project.renderStore(store, drawn.tree); },
    folds: (host) => project.foldPanel(host),
    libraryCard: (host, onClose) => project.libraryCard(host, onClose),
    deselect: () => mine.view?.select(undefined),
    openIncrement: (id) => { rail?.show("arcs"); mine.arcs?.openIncrement(id); },
  });
}

function onSelect<View extends ForestGlobe>(s: Scope<View>, selection: ForestSelection): void {
  const dataset = s.c.body.dataset;
  delete dataset.selected;
  delete dataset.note;
  delete dataset.store;
  if (selection?.kind === "story") dataset.selected = selection.id;
  if (selection?.kind === "store") dataset.store = selection.id;
  if (selection?.kind === "note") dataset.note = selection.id;
  s.panel.choose(selection?.kind === "story" ? selection.capability : undefined, selection?.kind === "story" ? selection.gate : undefined);
}

async function mountViews<View extends ForestGlobe>(s: Scope<View>, view: View): Promise<boolean> {
  const { c, project, mine, surfaces } = s;
  if (s.rail && surfaceOn(surfaces, "sessions")) mine.sessions = project.sessions(view, s.rail.panel("sessions"));
  mine.teaching = project.teaching((target) => locateTarget(target, { document: c.document, globe: c.parts.globe }), (target) => readingNear(target, c.document), () => drawnIslands(c.parts.globe()));
  if (c.parts.pluginViews === 0) return true;
  const plugins = await project.plugins((id) => surfaceOn(surfaces, id));
  if (c.showing !== mine) {
    plugins.stop();
    return false;
  }
  mine.plugins = plugins;
  for (const { surface, why } of plugins.failed) console.error(`The ${surface} surface could not be loaded from the factory: ${why}`);
  return true;
}

function showLastRead<View extends ForestGlobe>(s: Base<View>, view: View): { last: AnnotatedTree | undefined; drawnWith: KeptDrawing | undefined } {
  const last = s.project.kept.read();
  const drawnWith = last === undefined ? undefined : s.project.drawing.read();
  if (last !== undefined) {
    const { created, states: was, survey } = drawnWith ?? { created: historyOf(s), states: s.project.states, survey: {} };
    view.show(forestScene(last, created, was, survey), new Map(storyNodes(last, created, survey).map((node) => [node.id, node.place])));
    s.c.status.showFreshness("Showing the forest as last read. Refreshing…");
  }
  return { last, drawnWith };
}

function readFailed<View extends ForestGlobe>(s: Scope<View>, error: unknown): void {
  const { c } = s;
  if (c.showing !== s.mine) return;
  s.started();
  c.parts.failed(`the forest of ${s.name} could not be read`, error);
  if (c.status.state() === "ready") return;
  const heading = "The forest could not be read";
  const message = messageOf(error);
  const stop = message.endsWith(".") ? "" : ".";
  if (c.body.dataset.fresh === "no") c.status.showFreshness(`${heading}: ${message}${stop} Showing it as last read; retrying…`);
  else c.status.showReadError(heading, `${message}${stop} Retrying…`);
}

function takeTree<View extends ForestGlobe>(s: Scope<View>, view: View, fresh: AnnotatedTree, news: News, survey: Survey, pins: Parameters<ForestReadingOptions["onTree"]>[3]): void {
  const { c, project, drawn } = s;
  const { status } = c;
  if (c.showing !== s.mine) return;
  const states = project.states;
  c.parts.answered();
  drawn.tree = fresh;
  drawn.surveyed = survey;
  states.add(news.lines);
  const scene = forestScene(fresh, historyOf(s), states, survey, pins);
  view.show(scene, new Map(storyNodes(fresh, historyOf(s), survey).map((node) => [node.id, node.place])));
  project.take(historyOf(s), news.lines);
  status.sayWhatWasDrawn(forestDrawn(scene));
  s.mine.teaching?.take({ tree: fresh, changes: historyOf(s), lines: s.page.held().lines, factory: c.onFactory, library: c.libraryOn });
  if (!s.panelHost.hidden) s.panel.show();
  project.kept.write(fresh);
  project.drawing.write(drawingOf(fresh, historyOf(s), states, survey));
  status.showFreshness(undefined);
  status.showReadError(undefined);
  status.setState("ready");
  startMark(c, "forest first fresh draw");
}

function readingOptions<View extends ForestGlobe>(s: Scope<View>, view: View, last: AnnotatedTree | undefined): Parameters<ProjectParts["reading"]>[0] {
  const { c } = s;
  return {
    onTree: (fresh, news, survey, pins) => takeTree(s, view, fresh, news, survey, pins),
    onError: (error) => readFailed(s, error),
    onSettled: () => {
      void (last === undefined ? Promise.resolve() : view.drawn()).then(() => { if (c.showing === s.mine) { c.status.showProgress(false); s.started(); } });
    },
  };
}

function watchArcs<View extends ForestGlobe>(s: Scope<View>, rail: Rail): void {
  const { c, mine, page } = s;
  let stopWaiting: (() => void) | undefined;
  let mounted = false;
  let openings = 0;
  const mountArcs = (): void => {
    if (mounted) return;
    mounted = true;
    stopWaiting?.();
    if (c.showing === mine) mine.arcs = s.project.arcs(rail.panel("arcs"), { onFreshDraw: () => startMark(c, "arcs first fresh draw"), onWaiting: (count) => rail.badge(count), onOpened: (capabilities, contracts) => {
      mine.view?.circle(capabilities, contracts);
      const opening = ++openings;
      c.document.body.dataset.rings = "drawing";
      void mine.view?.drawn().then(() => { if (openings === opening) c.document.body.dataset.rings = "drawn"; });
      s.drawn.opened = contracts;
      s.panel.show();
    }, startAfter: s.startAfter });
  };
  stopWaiting = page.subscribe({ onNews: mountArcs, onError: mountArcs });
}

function railOf<View extends ForestGlobe>(c: Context<View>, name: string, surfaces: Surfaces): Rail | undefined {
  const toggleHost = c.content.ownerDocument.querySelector<HTMLElement>(".app-bar > .app-factory") ?? undefined;
  return mountRail(c.content, { project: name, tabs: (["sessions", "arcs"] as const).filter((tab: RailTab) => surfaceOn(surfaces, tab)), ...(toggleHost ? { toggleHost } : {}) });
}

function mountCiTimes<View extends ForestGlobe>(c: Context<View>, project: ProjectParts<View>, rail: Rail): { stop(): void } {
  const ciHost = c.content.ownerDocument.createElement("aside");
  ciHost.className = "ci-times";
  ciHost.hidden = true;
  rail.lower().append(ciHost);
  return project.ciTimes(ciHost);
}

async function showForest<View extends ForestGlobe>(c: Context<View>, name: string): Promise<void> {
  c.status.showProgress(true);
  const { holder, panelHost } = mountHosts(c);
  const mine: Showing = {};
  c.showing = mine;
  const surfaces = await readSurfaces(c);
  if (c.showing !== mine) return;
  c.libraryOn = surfaceOn(surfaces, "library");
  const project = c.parts.project(name, timedRead(c));
  mine.page = project.page;
  const rail = railOf(c, name, surfaces);
  if (rail) {
    mine.rail = rail;
    mine.ciTimes = mountCiTimes(c, project, rail);
  }
  let started!: () => void;
  const startAfter = new Promise<void>((resolve) => { started = resolve; });
  const base: Base<View> = { c, name, mine, project, page: project.page, surfaces, rail, panelHost, drawn: { surveyed: {} }, started, startAfter };
  const s: Scope<View> = { ...base, panel: openPanel(base) };
  mine.panel = s.panel;
  const view = await project.openView(holder, (selection) => onSelect(s, selection), { library: c.libraryOn, opening: surfaceSetting(surfaces, "globe", "opening-zoom") });
  if (c.showing !== mine) return view.dispose();
  mine.view = view;
  if (!await mountViews(s, view)) return;
  const { last, drawnWith } = showLastRead(s, view);
  const reading = readingOptions(s, view, last);
  mine.reading = project.reading(drawnWith === undefined ? reading : { ...reading, survey: drawnWith.survey });
  if (rail && surfaceOn(surfaces, "arcs")) watchArcs(s, rail);
}

async function redraw<View extends ForestGlobe>(c: Context<View>, name: string): Promise<void> {
  stopShowing(c);
  c.status.setState("loading");
  delete c.body.dataset.drew;
  delete c.body.dataset.selected;
  await showForest(c, name).catch((error: unknown) => {
    c.parts.failed(`the forest of ${name} could not be drawn again`, error);
    showMessage(c, "error", "Something went wrong", messageOf(error));
  });
}

async function openProjects<View extends ForestGlobe>(c: Context<View>): Promise<void> {
  const { parts, status } = c;
  if (parts.problem !== null) return showMessage(c, "error", "The library could not be opened", parts.problem);
  if (parts.waiting !== null) return showMessage(c, "waiting", "Waiting for the library", parts.waiting);
  c.following = followProjects({
    read: () => parts.projectSelection().then((selection) => { parts.answered(); return selection; }),
    onChange: (selection) => showSelection(c, selection),
    onError: (error) => {
      parts.failed("the projects could not be read", error);
      const state = status.state();
      if (state !== "ready" && state !== "empty") showMessage(c, "error", "The projects could not be read", messageOf(error));
    },
  });
}

export function openProjectPage<View extends ForestGlobe>(parts: PageParts<View>): ProjectPage {
  const { document, content } = parts;
  const c: Context<View> = { parts, document, content, body: document.body, status: pageStatus(document, content), marked: new Set<string>(), onFactory: false, libraryOn: true };
  void openProjects(c).catch((error: unknown) => {
    parts.failed("the page could not open", error);
    showMessage(c, "error", "Something went wrong", messageOf(error));
  });

  return {
    libraryOn: () => c.libraryOn,
    refresh: (again) => c.following?.refresh(again) ?? Promise.resolve(),
    surfacesChanged: () => c.current !== undefined && c.showing !== undefined ? redraw(c, c.current) : Promise.resolve(),
    choiceFailed(error) {
      parts.failed("the project could not be selected", error);
      showMessage(c, "error", "The project could not be selected", messageOf(error));
      void c.following?.refresh(true);
    },
    stop() {
      c.following?.stop();
      stopShowing(c);
    },
  };
}
