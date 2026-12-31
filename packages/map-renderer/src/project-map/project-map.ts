import { drawingOf, drillDown, forestDrawn, forestScene, linkedStores, storyNodes, type ForestReadingOptions, type ForestScene, type KeptDrawing, type StoryPanel } from "@storytree/forest";
import type { SharedStore } from "@storytree/library";

type AnnotatedTree = Parameters<typeof drawingOf>[0];

type PageReading = NonNullable<ForestReadingOptions["reading"]>;
type News = Parameters<ForestReadingOptions["onTree"]>[1];
type Survey = NonNullable<Parameters<typeof forestScene>[3]>;
type Pins = Parameters<ForestReadingOptions["onTree"]>[3];
type PartStates = Parameters<typeof forestScene>[2];
type Changes = ReturnType<PageReading["held"]>["changes"];

export type { ForestReadingOptions, KeptDrawing, StoryPanel };

export type ForestSelection = { kind: "story"; id: string; capability?: string; gate?: readonly [string, string] } | { kind: "note"; id: string } | { kind: "store"; id: string } | undefined;

export interface ForestGlobe {
  show(scene: ForestScene, places: ReadonlyMap<string, number>): void;
  drawn(): Promise<void>;
  select(story: string | undefined): void;
  circle(capabilities: readonly string[] | undefined, contracts?: readonly string[] | undefined): void;
  dispose(): void;
}

export interface ProjectMapParts {
  states: PartStates & { add(lines: News["lines"]): void };
  kept: { read(): AnnotatedTree | undefined; write(tree: AnnotatedTree): void };
  drawing: { read(): KeptDrawing | undefined; write(drawing: ReturnType<typeof drawingOf>): void };
  history(): Changes;
  renderPanel(drilled: StoryPanel, selected: string | undefined, options: { details: boolean; gate: readonly [string, string] | undefined; open: readonly string[] | undefined }): string;
  renderStore(store: SharedStore, tree: AnnotatedTree | undefined): string;
  details: boolean;
}

export interface ProjectMap {
  showLastRead(view: ForestGlobe): { last: AnnotatedTree | undefined; drawnWith: KeptDrawing | undefined };
  takeTree(view: ForestGlobe, fresh: AnnotatedTree, lines: News["lines"], survey: Survey, pins: Pins): ReturnType<typeof forestDrawn>;
  panel: {
    drill(story: string): StoryPanel | undefined;
    render(drilled: StoryPanel, selected: string | undefined, gate: readonly [string, string] | undefined): string;
    store(address: string): string | undefined;
  };
  open(contracts: readonly string[] | undefined): void;
}

export function openProjectMap(parts: ProjectMapParts): ProjectMap {
  const drawn: { tree?: AnnotatedTree; surveyed: Survey; opened?: readonly string[] | undefined } = { surveyed: {} };
  const placesOf = (tree: AnnotatedTree, created: Parameters<typeof storyNodes>[1], survey: Survey): Map<string, number> => new Map(storyNodes(tree, created, survey).map((node) => [node.id, node.place]));
  return {
    showLastRead(view) {
      const last = parts.kept.read();
      const drawnWith = last === undefined ? undefined : parts.drawing.read();
      if (last !== undefined) {
        const { created, states: was, survey } = drawnWith ?? { created: parts.history(), states: parts.states, survey: {} };
        view.show(forestScene(last, created, was, survey), placesOf(last, created, survey));
      }
      return { last, drawnWith };
    },
    takeTree(view, fresh, lines, survey, pins) {
      drawn.tree = fresh;
      drawn.surveyed = survey;
      parts.states.add(lines);
      const scene = forestScene(fresh, parts.history(), parts.states, survey, pins);
      view.show(scene, placesOf(fresh, parts.history(), survey));
      parts.kept.write(fresh);
      parts.drawing.write(drawingOf(fresh, parts.history(), parts.states, survey));
      return forestDrawn(scene);
    },
    panel: {
      drill: (story) => drawn.tree === undefined ? undefined : drillDown(drawn.tree, story, parts.states, parts.history(), drawn.surveyed),
      render: (drilled, selected, gate) => parts.renderPanel(drilled, selected, { details: parts.details, gate, open: drawn.opened }),
      store: (address) => {
        const store = drawn.tree === undefined ? undefined : linkedStores(drawn.tree.stories).find((each) => each.address === address);
        return store === undefined ? undefined : parts.renderStore(store, drawn.tree);
      },
    },
    open: (contracts) => { drawn.opened = contracts; },
  };
}
