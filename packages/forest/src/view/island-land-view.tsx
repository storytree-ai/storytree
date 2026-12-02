import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Group } from "three";
import type { ClaimTint, PointerTint } from "@storytree/forest";
import { islandNormal, onIslandSurface, sheetEyeZoom, usePlanetGrowth, type IslandDock } from "@storytree/forest-world/planet";
import type { Island } from "@storytree/forest";
import { IslandOpenWork, openWorkMarks, sizeOpenWork } from "./open-work.js";
import { lightTerritories, territoryLand } from "./territory-land.js";
import { islandRoadMarks, landFill, ringGate, type GatePick } from "./island-roads.js";
import { capabilityPlates } from "./nameplates.js";
import { islandRoadsWhenRouted, knownIslandRoads, pageIslandRouter, roadsVersion, subscribeRoads, type RoadsAsk } from "../territories/island-roads.js";
import { islandRelief } from "../territories/island-relief.js";
import { islandReliefMarks } from "./island-relief.js";
import { ClaimMarks } from "./claim-flag.js";
import { islandLayoutSteps, type Link } from "../territories/link-layout.js";
import { useLayingOut } from "./layout-progress.js";
import { awaitingLayout, keptVersion, pageTerritorySearcher, searchIsland, subscribeKept } from "../territories/kept-layout.js";
import { reducedMotion } from "./island-overlays.js";
import { claimsInside, claimsOn, gatePosts, pointersOn } from "./planet-update.js";
import { besideOpen } from "./top-marks.js";
import { growLand, IslandOpening, presentDetail, TerritoryDrawOn, type GlobeSurfaces } from "./globe-surfaces.js";
import type { DetailStore } from "./zoom-detail.js";
import { useBuiltInSteps } from "./build-turns.js";
import type { TerritoryMap } from "../territories/territories.js";
import { partCrossings } from "../territories/nested-territories.js";
import type { SceneParts } from "../render/scene-parts.js";
import { openedOn, OpenedStore, rollUp } from "./opened-capability.js";
import { OpenedCapability } from "./opened-capability-view.js";
import { disposeMarks, OPEN_WORK_LIFT, ROAD_LIFT, TERRITORY_LIFT, type DrawnLand, type OpenedLand } from "./drawn-land.js";

export function useKept<T>(value: T, keyOf: (value: T) => string): T {
  const kept = useRef<{ key: string; value: T }>(undefined);
  const key = keyOf(value);
  if (kept.current?.key !== key) kept.current = { key, value };
  return kept.current.value;
}

type Lighting = { capabilities: ReadonlyMap<string, "in-window" | "faded">; colour: string };

type TerritoriesProps = {
  story: string;
  detail: DetailStore;
  opened: OpenedStore;
  parts?: readonly SceneParts[] | undefined;
  circled: ReadonlySet<string> | undefined;
  rung?: ReadonlySet<string> | undefined;
  gate?: GatePick | undefined;
  picked?: string | undefined;
  selection?: string | undefined;
  land: NonNullable<Island["land"]>;
  coast: readonly (readonly { x: number; z: number }[])[];
  links: readonly Link[];
  docks: readonly IslandDock[] | undefined;
  claimed: ReadonlyMap<string, ClaimTint>;
  pointed: ReadonlyMap<string, PointerTint>;
  radius: number;
  lighting: Lighting;
  surfaces: GlobeSurfaces;
};

export function Territories(props: TerritoriesProps) {
  const { story, land: given, coast: givenCoast, links, docks: givenDocks, claimed, pointed: allPointed } = props;
  const { clock } = useThree();
  const land = useKept(given, JSON.stringify), coast = useKept(givenCoast, JSON.stringify), docks = useKept(givenDocks, (docks) => JSON.stringify(docks ?? null));
  const parts = useKept(props.parts, (parts) => JSON.stringify(parts ?? null));
  const tints = useKept(claimed, tints => claimsOn(tints, land));
  const inside = useKept(claimed, tints => claimsInside(tints, parts ?? []));
  const pointed = useKept(useMemo(() => pointersOn(allPointed, land), [allPointed, land]), (here) => JSON.stringify([...here]));
  const [joined] = useState(() => sinceFirstIsland(clock));
  const kept = useSyncExternalStore(subscribeKept, keptVersion);
  const searcher = useMemo(() => pageTerritorySearcher(), []);
  const awaiting = awaitingLayout(story, land.territories, searcher);
  const [waited, setWaited] = useState(awaiting);
  useEffect(() => { if (awaiting) setWaited(true); }, [awaiting]);
  const asked = useMemo(() => ({}), [story, land, coast, links, docks, kept, awaiting]);
  const built = useBuiltInSteps(function* () { return { asked, map: awaiting ? undefined : yield* islandLayoutSteps(story, land.territories, coast, links, docks) }; }, [asked]);
  const map = built?.map;
  useLayingOut(story, docks !== undefined && built?.asked === asked && map !== undefined);
  useEffect(() => { if (docks !== undefined) searchIsland(story, { shares: land.territories, coast, links, docks }, searcher); }, [story, land, coast, links, docks, searcher]);
  return map === undefined || awaiting ? null : <IslandLand {...props} land={land} coast={coast} docks={docks} parts={parts} tints={tints} inside={inside} pointed={pointed} map={map} joined={waited ? Infinity : joined} />;
}

const firstIsland = new WeakMap<object, number>();

function sinceFirstIsland(clock: { getElapsedTime(): number }): number {
  const now = clock.getElapsedTime();
  if (!firstIsland.has(clock)) firstIsland.set(clock, now);
  return now - firstIsland.get(clock)!;
}

type IslandLandProps = Omit<TerritoriesProps, "claimed"> & { tints: ReadonlyMap<string, ClaimTint>; inside: ReadonlyMap<string, ClaimTint>; map: TerritoryMap; joined: number };

function IslandLand(props: IslandLandProps) {
  const { story, map, coast, links, docks, tints, radius, parts } = props;
  const routedVersion = useSyncExternalStore(subscribeRoads, roadsVersion);
  const ask = useMemo((): RoadsAsk | undefined => docks === undefined ? undefined : { story, map, links, docks, names: capabilityPlates(map) }, [story, map, links, docks]);
  const roads = useMemo(() => ask === undefined ? undefined : knownIslandRoads(ask), [ask, routedVersion]);
  useEffect(() => {
    if (ask === undefined || roads !== undefined) return;
    const overtaken = new AbortController();
    islandRoadsWhenRouted(ask, pageIslandRouter(), overtaken.signal);
    return () => overtaken.abort();
  }, [ask, roads]);
  const asked = useMemo(() => ({}), [map, coast, tints, radius, roads, parts]);
  const built = useBuiltInSteps(function* (): Generator<void, { asked: object; drawn: DrawnLand }, void> {
    const relief = roads === undefined ? undefined : islandRelief(map, roads);
    if (relief !== undefined) yield;
    const onLand = onIslandSurface(radius, TERRITORY_LIFT + (relief?.height ?? 0));
    const group = territoryLand(map, onLand, coast, tints, roads);
    if (roads !== undefined && relief !== undefined) {
      let built = false;
      try {
        yield;
        const fill = landFill(map, group);
        group.add(islandReliefMarks(relief, onIslandSurface(radius, TERRITORY_LIFT), fill));
        yield;
        const marks = islandRoadMarks(roads, onIslandSurface(radius, ROAD_LIFT), fill, relief);
        for (const { capability, lanes } of parts ?? []) rollUp(marks, capability, partCrossings(map, roads, capability, lanes, docks ?? []));
        group.add(marks);
        built = true;
      } finally { if (!built) disposeMarks(group); }
    }
    group.traverse((mark) => { if (mark !== group) { mark.updateMatrix(); mark.matrixAutoUpdate = false; } });
    return { asked, drawn: { group, map, roads, relief, onLand } };
  }, [asked]);
  const drawn = built?.drawn;
  useLayingOut(story, built?.asked === asked);
  return drawn === undefined ? null : <DrawnIsland {...props} drawn={drawn} />;
}

function DrawnIsland({ story, drawn, land, coast, docks, tints: allTints, inside, pointed, radius, lighting, surfaces, gate, picked: allPicked, selection, circled: allCircled, rung, detail, joined, opened, parts }: IslandLandProps & { drawn: DrawnLand }) {
  const { invalidate, clock, camera, size, gl, scene } = useThree();
  const relief = drawn.relief, onLand = drawn.onLand;
  const level = useSyncExternalStore(detail.subscribe, detail.get);
  const open = useSyncExternalStore(opened.subscribe, opened.get);
  const openParts = openedOn(open, story, level, surfaces.territories !== false, drawn.roads !== undefined && drawn.relief !== undefined, parts);
  const shown = openParts?.capability;
  const tints = useMemo(() => besideOpen(allTints, shown), [allTints, shown]);
  const circled = useMemo(() => besideOpen(allCircled, shown), [allCircled, shown]);
  const picked = besideOpen(allPicked, shown);
  const openWork = useMemo(() => new IslandOpenWork(), []);
  useEffect(() => () => openWork.dispose(), [openWork]);
  const onOpenWork = useMemo(() => onIslandSurface(radius, OPEN_WORK_LIFT + (relief?.height ?? 0)), [radius, relief]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => gl.compile(drawn.group, camera, scene));
    return () => cancelAnimationFrame(frame);
  }, [gl, camera, scene, drawn]);
  useLayoutEffect(() => {
    const fresh = openWork.show(openWorkMarks(drawn.map, circled, drawn.roads, picked, rung), onOpenWork, sheetEyeZoom(camera, size));
    invalidate();
    if (fresh.length === 0) return;
    const frame = requestAnimationFrame(() => { for (const layer of fresh) gl.compile(layer, camera, scene); });
    return () => cancelAnimationFrame(frame);
  }, [openWork, drawn, circled, picked, rung, onOpenWork, gl, camera, scene, invalidate]);
  const gateRing = useMemo(() => drawn.group.getObjectByName("gate-ring") as Group | undefined, [drawn]);
  useLayoutEffect(() => {
    if (drawn.roads === undefined) return;
    ringGate(drawn.group, drawn.roads, gate, sheetEyeZoom(camera, size) * (drawn.group.matrixWorld.getMaxScaleOnAxis() || 1));
    invalidate();
  }, [drawn, gate, invalidate]);
  const marks = useMemo(() => new ClaimMarks(), []);
  useEffect(() => () => marks.dispose(), [marks]);
  const first = useRef(true);
  useEffect(() => {
    marks.setLand(drawn.map, onLand, islandNormal(radius), land.files.length === 0, coast, drawn.roads === undefined ? undefined : gatePosts(drawn.roads.gates));
    invalidate();
  }, [marks, drawn, land.files.length, coast, radius, onLand, invalidate]);
  useEffect(() => {
    marks.claims(tints, clock.getElapsedTime(), { standing: first.current && joined < 1, reduced: reducedMotion() });
    first.current = false;
    invalidate();
  }, [marks, tints, clock, invalidate]);
  useEffect(() => {
    marks.pointers(pointed);
    invalidate();
  }, [marks, pointed, invalidate]);
  useFrame(() => {
    const zoom = sheetEyeZoom(camera, size);
    if (marks.frame(clock.getElapsedTime(), { zoom, eye: camera.quaternion, reduced: reducedMotion() })) invalidate();
    if (openWork.size(zoom * (openWork.root.matrixWorld.getMaxScaleOnAxis() || 1))) invalidate();
    if (gateRing !== undefined && gateRing.children.length > 0 && sizeOpenWork(gateRing, zoom * (gateRing.matrixWorld.getMaxScaleOnAxis() || 1))) invalidate();
  });
  const growth = usePlanetGrowth();
  const whole = useRef(false);
  const grow = useCallback(() => growLand(drawn.group, { capability: id => growth.capability(id) }), [drawn, growth]);
  const drawOn = useMemo(() => new TerritoryDrawOn(), []);
  const opening = useMemo(() => new IslandOpening(), []);
  useLayoutEffect(() => {
    lightTerritories(drawn.group, surfaces.sessionTints ? lighting.capabilities : new Map(), lighting.colour);
    const standing = opening.built(docks !== undefined && drawn.roads !== undefined) && joined < 1;
    drawOn.take(drawn.group, surfaces.territories, clock.getElapsedTime(), { standing, reduced: reducedMotion() });
    marks.root.visible = surfaces.sessionTints;
    whole.current = grow();
    invalidate();
  }, [drawn, marks, drawOn, opening, lighting, surfaces, clock, grow, invalidate]);
  useFrame(() => {
    opening.drew();
    if (drawOn.frame(clock.getElapsedTime(), reducedMotion())) invalidate();
    if (!whole.current) whole.current = grow();
  });
  useLayoutEffect(() => {
    presentDetail(drawn.group, level);
    invalidate();
  }, [drawn, level, surfaces, invalidate]);
  useEffect(() => () => disposeMarks(drawn.group), [drawn]);
  return <><primitive object={drawn.group} />{openParts !== undefined
    && <OpenedCapability story={story} parts={openParts} drawn={drawn as OpenedLand} docks={docks} radius={radius} opened={opened} inside={inside} circled={allCircled} selection={selection} surfaces={surfaces} />}<primitive object={marks.root} />{surfaces.territories !== false && <primitive object={openWork.root} />}</>;
}

