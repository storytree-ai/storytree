import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Group } from "three";
import type { ClaimTint } from "@storytree/forest";
import { islandNormal, onIslandSurface, sheetEyeZoom, type IslandDock } from "@storytree/forest-world/planet";
import { islandRoadsWhenRouted, knownIslandRoads, pageIslandRouter, roadsVersion, subscribeRoads, type IslandRoads, type RoadsAsk } from "../territories/island-roads.js";
import { keepPartSeeds, keptPartSeeds, nestedLayoutSteps, partCrossings, regionOf, type NestedLayout, type PartCrossing } from "../territories/nested-territories.js";
import type { SceneParts } from "../render/scene-parts.js";
import { useBuiltInSteps } from "./build-turns.js";
import { OPEN_WORK_LIFT, ROAD_LIFT, type OpenedLand } from "./drawn-land.js";
import { landFill } from "./island-roads.js";
import { reducedMotion } from "./island-overlays.js";
import { capabilityPlates } from "./nameplates.js";
import { disposeOpened, dockedClashes, hiddenByOpening, hideForOpening, openedMarks, reachPlates, type OpenedStore } from "./opened-capability.js";
import type { GlobeSurfaces } from "./globe-surfaces.js";
import { OpenedTopMarks } from "./top-marks.js";

type OpenedProps = {
  story: string;
  parts: SceneParts;
  drawn: OpenedLand;
  docks: readonly IslandDock[] | undefined;
  radius: number;
  opened: OpenedStore;
  inside: ReadonlyMap<string, ClaimTint>;
  circled: ReadonlySet<string> | undefined;
  selection?: string | undefined;
  surfaces: GlobeSurfaces;
};

type Clashes = Record<string, readonly string[]>;

export function OpenedCapability({ story, parts, drawn, docks, radius, opened, inside, circled, selection, surfaces }: OpenedProps) {
  const { capability } = parts;
  const { at, crossings, layout, clashes } = useNestedLayout(story, parts, drawn, docks);
  const inner = useInnerRoads(layout, parts, crossings);
  useOpenedNames(opened, story, parts, layout, inner, clashes);
  const marks = useOpenedMarks({ drawn, parts, layout, inner, clashes, at, radius });
  useMountedMarks(marks, inner, drawn, capability);
  const top = useTopMarks({ capability, layout, drawn, radius, inside, circled, inner, selection });
  top.visible(surfaces.sessionTints, surfaces.territories !== false);
  return <primitive object={top.root} />;
}

function useNestedLayout(story: string, parts: SceneParts, drawn: OpenedLand, docks: readonly IslandDock[] | undefined) {
  const { capability } = parts;
  const at = drawn.map.territories.findIndex((t) => t.capability === capability);
  const region = useMemo(() => at < 0 ? [] : regionOf(drawn.map, at), [drawn.map, at]);
  const crossings = useMemo(() => partCrossings(drawn.map, drawn.roads, capability, parts.lanes, docks ?? []), [drawn, capability, parts, docks]);
  const asked = useMemo(() => ({}), [region, parts, crossings]);
  const built = useBuiltInSteps(function* () {
    return { asked, layout: yield* nestedLayoutSteps(region, parts.shares, parts.links, crossings, keptPartSeeds(story, capability)) };
  }, [asked]);
  const layout = built?.asked === asked ? built.layout : undefined;
  const clashes = useMemo(() => layout === undefined ? {} : dockedClashes(parts.clashes ?? {}, crossings, layout), [layout, parts, crossings]);
  useEffect(() => {
    if (layout !== undefined && layout.seeds !== undefined) keepPartSeeds(story, capability, layout.seeds);
  }, [layout, story, capability]);
  return { at, crossings, layout, clashes };
}

function useInnerRoads(layout: NestedLayout | undefined, parts: SceneParts, crossings: readonly PartCrossing[]): IslandRoads | undefined {
  const ask = useMemo((): RoadsAsk | undefined => layout === undefined ? undefined : {
    map: layout.map,
    links: [...parts.links, ...crossings.flatMap((crossing) => crossing.links.map((key) => { const [from, to] = key.split("->") as [string, string]; return { from, to }; }))],
    docks: crossings.map((crossing) => ({ local: { x: crossing.local.x - layout.centre.x, z: crossing.local.z - layout.centre.z }, links: crossing.links })),
    names: capabilityPlates(layout.map),
  }, [layout, parts, crossings]);
  const routedVersion = useSyncExternalStore(subscribeRoads, roadsVersion);
  const inner = useMemo(() => ask === undefined ? undefined : knownIslandRoads(ask), [ask, routedVersion]);
  useEffect(() => {
    if (ask === undefined || inner !== undefined) return;
    const overtaken = new AbortController();
    islandRoadsWhenRouted(ask, pageIslandRouter(), overtaken.signal);
    return () => overtaken.abort();
  }, [ask, inner]);
  return inner;
}

function useOpenedNames(opened: OpenedStore, story: string, parts: SceneParts, layout: NestedLayout | undefined, inner: IslandRoads | undefined, clashes: Clashes): void {
  const { capability } = parts;
  useEffect(() => {
    if (layout === undefined) return;
    const names = new Map(parts.shares.map((share) => [share.capability, share.title]));
    opened.name(story, capability, [
      ...capabilityPlates(layout.map).map((plate) => ({ part: plate.capability, title: names.get(plate.capability) ?? plate.title, x: plate.x + layout.centre.x, z: plate.z + layout.centre.z })),
      ...(inner === undefined ? [] : reachPlates(layout, inner, clashes)),
    ]);
  }, [layout, inner, clashes, story, capability, parts, opened]);
}

function useOpenedMarks({ drawn, parts, layout, inner, clashes, at, radius }: { drawn: OpenedLand; parts: SceneParts; layout: NestedLayout | undefined; inner: IslandRoads | undefined; clashes: Clashes; at: number; radius: number }): Group | undefined {
  const { capability } = parts;
  return useMemo(() => {
    if (layout === undefined) return undefined;
    const kept = inner === undefined ? [] : hiddenByOpening(drawn.map, drawn.roads, capability).kept;
    const relief = drawn.relief, onGround = onIslandSurface(radius, ROAD_LIFT);
    const cells = drawn.map.cells.filter((cell) => cell.territory === at).map((cell) => cell.polygon);
    const words = new Map(parts.shares.flatMap(({ capability: part, status, parked, title, description }) => status === undefined ? [] : [[part, { status, ...(parked === undefined ? {} : { parked }), title, ...(description === undefined ? {} : { description }) }] as const]));
    return openedMarks(capability, layout, inner, kept, cells, drawn.map.coast, (p) => { const v = onGround(p); v.y += relief.raise(p); return v; }, landFill(drawn.map, drawn.group), words, clashes);
  }, [layout, inner, drawn, capability, at, radius, parts, clashes]);
}

function useMountedMarks(marks: Group | undefined, inner: IslandRoads | undefined, drawn: OpenedLand, capability: string): void {
  const { invalidate, gl, camera, scene } = useThree();
  useLayoutEffect(() => {
    if (marks === undefined) return;
    drawn.group.add(marks);
    const roads = drawn.group.getObjectByName("island-roads");
    const shown = inner === undefined || roads === undefined ? () => {} : hideForOpening(roads, drawn.map, drawn.roads, capability);
    const frame = requestAnimationFrame(() => gl.compile(marks, camera, scene));
    invalidate();
    return () => { cancelAnimationFrame(frame); shown(); marks.removeFromParent(); disposeOpened(marks); invalidate(); };
  }, [marks, inner, drawn, capability, gl, camera, scene, invalidate]);
}

type TopUse = { capability: string; layout: NestedLayout | undefined; drawn: OpenedLand; radius: number; inside: ReadonlyMap<string, ClaimTint>; circled: ReadonlySet<string> | undefined; inner: IslandRoads | undefined; selection: string | undefined };

function useTopMarks({ capability, layout, drawn, radius, inside, circled, inner, selection }: TopUse): OpenedTopMarks {
  const { invalidate, gl, camera, scene, clock, size } = useThree();
  const top = useMemo(() => new OpenedTopMarks(), []);
  useEffect(() => () => top.dispose(), [top]);
  const first = useRef(true);
  useEffect(() => {
    if (layout === undefined) return;
    top.setLand(capability, layout, drawn.onLand, onIslandSurface(radius, OPEN_WORK_LIFT + drawn.relief.height), islandNormal(radius));
    invalidate();
  }, [top, capability, layout, drawn, radius, invalidate]);
  useEffect(() => {
    if (layout === undefined) return;
    top.claims(inside, clock.getElapsedTime(), { standing: first.current, reduced: reducedMotion() });
    first.current = false;
    invalidate();
  }, [top, layout, inside, clock, invalidate]);
  useLayoutEffect(() => {
    if (layout === undefined) return;
    const fresh = top.rings(circled, inner, selection, sheetEyeZoom(camera, size));
    invalidate();
    if (fresh.length === 0) return;
    const frame = requestAnimationFrame(() => { for (const layer of fresh) gl.compile(layer, camera, scene); });
    return () => cancelAnimationFrame(frame);
  }, [top, layout, circled, inner, selection, gl, camera, scene, invalidate]);
  useFrame(() => {
    if (top.frame(clock.getElapsedTime(), { zoom: sheetEyeZoom(camera, size), eye: camera.quaternion, reduced: reducedMotion() })) invalidate();
  });
  return top;
}
