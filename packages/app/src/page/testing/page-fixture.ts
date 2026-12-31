import { setImmediate } from "node:timers/promises";
import type { TestContext } from "node:test";
import type { ProjectMap } from "@storytree/map-renderer/project-map";
import { Window } from "happy-dom";

import { captureSeed } from "../../../../../apps/desktop/src/capture/index.js";
import type { ProjectSelection } from "../../projects/selection.js";
import type { SurfacesResult } from "../../surfaces/bridge.js";
import { openProjectPage, type ForestGlobe, type ForestSelection, type PageParts, type ProjectParts } from "../page.js";

type AnnotatedTree = Parameters<ProjectMap["takeTree"]>[1];
type NewsListener = Parameters<ProjectParts["page"]["subscribe"]>[0];
type Reading = Parameters<ProjectParts["reading"]>[0];
type TimedRead = Parameters<PageParts["project"]>[1];

const { seed } = captureSeed("forest");
export const tree = seed.tree as AnnotatedTree;
export const story = tree.stories.find((each) => each.capabilities.length >= 2)!;
export const settled = () => setImmediate();
const timed = new WeakSet<TestContext>();

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export interface Drawn {
  name: string;
  mounted: string[];
  stopped: string[];
  view: ForestGlobe & { scenes: number; scene?: unknown; select(selection: unknown): void; selected: unknown[]; disposed: boolean; circled: (readonly string[] | undefined)[]; circledContracts: (readonly string[] | undefined)[]; onSelect: (selection: ForestSelection) => void; painted: ReturnType<typeof deferred<void>> };
  reading: Reading | undefined;
  teaching: { factory: boolean; library: boolean | undefined }[];
  locate: Parameters<ProjectParts["teaching"]>[0] | undefined;
  readingNear: Parameters<ProjectParts["teaching"]>[1] | undefined;
  islands: Parameters<ProjectParts["teaching"]>[2] | undefined;
  rendered: (string | undefined)[];
  gates: (readonly [string, string] | undefined)[];
  opens: (readonly string[] | undefined)[];
  details: boolean[];
  folded: (string | undefined)[];
  kept: AnnotatedTree | undefined;
  timed: { read(): Promise<unknown> } | undefined;
  hosts: { arcs?: HTMLElement; sessions?: HTMLElement; ciTimes?: HTMLElement };
  waiting: ((count: number) => void) | undefined;
  opened: ((capabilities: readonly string[] | undefined, contracts: readonly string[] | undefined) => void) | undefined;
  increments: string[];
  arcsStart: PromiseLike<unknown> | undefined;
  listeners: NewsListener[];
  events: string[];
}

export type PageAnswers = Partial<Pick<PageParts, "problem" | "waiting" | "projectSelection" | "readSurfaces" | "globe" | "pluginViews">> & {
  openView?: (name: string) => Promise<void>;
  plugins?: (on: (surface: string) => boolean) => Promise<{ stop(): void; failed: [] }>;
  kept?: AnnotatedTree;
};

function drawnView(mine: () => Drawn): Drawn["view"] {
  return {
    scenes: 0, selected: [], disposed: false, circled: [], circledContracts: [], onSelect: () => {}, painted: deferred<void>(),
    show(scene) { mine().view.scenes++; mine().view.scene = scene; },
    drawn: () => mine().view.painted.promise,
    select(picked) { mine().view.selected.push(picked); },
    circle(capabilities, contracts) { mine().view.circled.push(capabilities); mine().view.circledContracts.push(contracts); },
    dispose() { mine().view.disposed = true; },
  };
}

function newDrawn(name: string, answers: PageAnswers): Drawn {
  const mine: Drawn = {
    name, mounted: [], stopped: [], reading: undefined, teaching: [], locate: undefined, readingNear: undefined, islands: undefined, rendered: [], gates: [], opens: [], details: [], folded: [],
    kept: answers.kept, timed: undefined, hosts: {}, waiting: undefined, opened: undefined, increments: [], arcsStart: undefined, listeners: [], events: [],
    view: undefined as unknown as Drawn["view"],
  };
  mine.view = drawnView(() => mine);
  return mine;
}

function pageOf(mine: Drawn): ProjectParts["page"] {
  return {
    held: () => ({ changes: [], lines: [] }),
    subscribe: (listener: NewsListener) => { mine.listeners.push(listener); return () => { mine.listeners.splice(mine.listeners.indexOf(listener), 1); }; },
    stop: () => { mine.stopped.push("page"); },
  } as unknown as ProjectParts["page"];
}

function teachingOf(mine: Drawn): ProjectParts["teaching"] {
  return (locate, readingNear, islands) => {
    mine.locate = locate;
    mine.readingNear = readingNear;
    mine.islands = islands;
    return { take: (reading) => { mine.teaching.push({ factory: reading.factory, library: reading.library }); }, stop: () => { mine.stopped.push("teaching"); } };
  };
}

function readingOf(mine: Drawn): ProjectParts["reading"] {
  return (options) => {
    mine.reading = options;
    let asked = false;
    mine.listeners.push({ onNews: () => { if (!asked) mine.events.push("tree asked"); asked = true; }, onError: () => {} });
    return { stop: () => { mine.stopped.push("reading"); } };
  };
}

function panelsOf(mine: Drawn): Pick<ProjectParts, "renderPanel" | "renderStore" | "foldPanel"> {
  return {
    renderPanel: (drilledPanel, selected, options) => {
      mine.rendered.push(selected);
      mine.gates.push(options.gate);
      mine.opens.push(options.open);
      mine.details.push(options.details);
      return selected === undefined ? "" : `<section class="panel-detail" data-capability-id="${selected}"></section>`;
    },
    renderStore: (store, plan) => `<h2>${store.address}</h2><p class="store-plan">${plan === undefined ? "no plan" : plan.stories.map((story) => story.id).join(" ")}</p><button type="button" class="panel-close">×</button>`,
    foldPanel: (panel) => { mine.folded.push(panel.querySelector<HTMLElement>(".panel-detail")?.dataset.capabilityId); },
  };
}

function surfacesOf(mine: Drawn, answers: PageAnswers): Pick<ProjectParts, "arcs" | "sessions" | "ciTimes" | "plugins"> {
  const surface = (id: string) => { mine.mounted.push(id); return { stop: () => { mine.stopped.push(id); } }; };
  return {
    arcs: (host, on) => { mine.events.push("arcs mounted"); mine.hosts.arcs = host; mine.waiting = on.onWaiting; mine.opened = on.onOpened; mine.arcsStart = on.startAfter; return { ...surface("arcs"), openIncrement: (id: string) => { mine.increments.push(id); } }; },
    sessions: (_view, host) => { mine.hosts.sessions = host; return surface("sessions"); },
    ciTimes: (host) => { mine.hosts.ciTimes = host; return surface("ci-times"); },
    plugins: (on) => answers.plugins!(on),
  };
}

function projectOf(drawn: Drawn[], answers: PageAnswers) {
  return (name: string, read: TimedRead): ProjectParts => {
    const mine = newDrawn(name, answers);
    drawn.push(mine);
    mine.timed = read({ read: async () => undefined });
    let kept: unknown;
    return {
      page: pageOf(mine),
      states: { part: () => "planned", add() {} },
      kept: { read: () => mine.kept, write: (written) => { mine.kept = written; } },
      drawing: { read: () => kept as never, write: (written) => { kept = written; } },
      ...surfacesOf(mine, answers),
      openView: async (_holder, onSelect, options) => {
        mine.view.onSelect = onSelect;
        if (options.library) mine.mounted.push("library");
        await answers.openView?.(name);
        return mine.view;
      },
      take() {},
      libraryCard: () => () => {},
      teaching: teachingOf(mine),
      reading: readingOf(mine),
      ...panelsOf(mine),
    };
  };
}

export function page(t: TestContext, answers: PageAnswers = {}) {
  if (!timed.has(t)) t.mock.timers.enable({ apis: ["setTimeout"] });
  timed.add(t);
  const window = new Window();
  const document = window.document as unknown as Document;
  const content = document.createElement("main");
  const bar = document.createElement("div");
  bar.id = "start-progress";
  document.body.append(bar, content);
  const failures: string[] = [];
  const marks: string[] = [];
  const menus: ProjectSelection[] = [];
  const drawn: Drawn[] = [];
  let selections = 0;
  let selection: ProjectSelection = { projects: ["site", "shop"], current: "site" };
  let surfaces: SurfacesResult = { ok: true, value: [] };
  const opened = openProjectPage({
    document,
    content,
    problem: null,
    waiting: null,
    menu: { update: (chosen) => { menus.push(chosen); } },
    projectSelection: async () => { selections++; return selection; },
    readSurfaces: async () => surfaces,
    startMark: async (name) => { marks.push(name); },
    failed: (what, error) => { failures.push(`${what}: ${error instanceof Error ? error.message : String(error)}`); },
    answered: () => {},
    globe: () => undefined,
    pluginViews: 0,
    ...answers,
    project: projectOf(drawn, answers),
  });
  t.after(() => opened.stop());
  return {
    page: opened, body: document.body, content, document, failures, marks, menus, drawn,
    get selections() { return selections; },
    choose(next: ProjectSelection) { selection = next; },
    surfaces(next: SurfacesResult) { surfaces = next; },
    last: () => drawn.at(-1)!,
    heard: (on = drawn.at(-1)!) => { for (const listener of [...on.listeners]) void listener.onNews({ changes: [], lines: [] }); },
    readFailed: (error: Error, on = drawn.at(-1)!) => { for (const listener of [...on.listeners]) listener.onError?.(error); },
    land: (on = drawn.at(-1)!, landed: AnnotatedTree = tree) => on.reading!.onTree(landed, { changes: [], lines: [] }, {}, []),
    heading: () => content.querySelector("h1")?.textContent,
    line: () => content.querySelector("p")?.textContent,
  };
}
