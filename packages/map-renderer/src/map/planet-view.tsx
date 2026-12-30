import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Quaternion, type Group } from "three";
import { claimTints, replayWisps, type SessionWisp } from "@storytree/forest";
import { selectionLanes } from "@storytree/forest";
import type { FacingIsland } from "./never-hidden.js";
import type { ForestScene } from "@storytree/forest";
import type { Descriptor3D } from "@storytree/forest-world";
import type { Island } from "@storytree/forest-world/scene";
import { PlanetWorldCanvas, sheetEyeZoom, UnderTheGlass, usePlanetGrowth, type IslandDock, type LanesNotice, type PlanetGrowth } from "@storytree/forest-world/planet";
import type { CodePlaces } from "@storytree/knowledge-core";
import { KnowledgeGlobePoints, useCodeLighting, type CoreUnderSheet, type KnowledgeCore } from "@storytree/knowledge-core/view";
import { SessionIslandEmphasis } from "./session-emphasis.js";
import { Navigation } from "./sheet-navigation-view.js";
import { Territories, useKept } from "./island-land-view.js";
import { ringedCapabilities, rungLinks } from "./open-work.js";
import type { Link } from "@storytree/forest/territories";
import { keptVersion, subscribeKept } from "@storytree/forest/territories";
import { IslandPins, NameplateCrowd, Nameplates, reducedMotion, SelectionRing, StorePins } from "./island-overlays.js";
import { movingSpots, MOVE_SECONDS, gateAfterSelection, pickGlobe, type ForestMode, type PickedGate } from "./planet-navigation.js";
import { memberTops, pickedOnTops, pickResolved, rolledToTops } from "./top-marks.js";
import type { GlobePose, PlacedGlobeControls } from "./globe-guide.js";
import { sheetLayout, sheetOpening, withDocks } from "./sheet-navigation.js";
import { sameNames } from "./painted-scenes.js";
import { shownSurfaces as surfacesFor, type GlobeSurfaces } from "./globe-surfaces.js";
import { DetailStore } from "./zoom-detail.js";
import type { SceneParts } from "@storytree/forest";
import type { PinReading } from "@storytree/map/pins";
import { openedAt, OpenedStore, opensAt, readsUnder } from "./opened-capability.js";

export type PlanetViewProps = {
  onControls?: ((controls: PlacedGlobeControls | undefined) => void) | undefined;
  onPainted?: ((scene: ForestScene, circled: readonly string[] | undefined, circledContracts: readonly string[] | undefined) => void) | undefined;
  surfaces?: Partial<GlobeSurfaces> | undefined;
  sideOffset?: number | undefined;
  aside?: number | undefined;
  mode?: ForestMode;
  library?: boolean;
  onLibraryHung?: (() => void) | undefined;
  framing?: number | undefined;
  frame?: ForestScene | undefined;
  easeMoves?: boolean | undefined;
  growth?: PlanetGrowth | undefined;
  recordedSessions?: readonly { at: string; wisps: readonly SessionWisp[] }[] | undefined;
  core: KnowledgeCore;
  scene: ForestScene;
  places: ReadonlyMap<string, number>;
  wisps: readonly SessionWisp[];
  selected: string | undefined;
  selectedCapability?: string | undefined;
  highlighted?: readonly string[] | undefined;
  circled?: readonly string[] | undefined;
  circledContracts?: readonly string[] | undefined;
  onPick: (story: string | undefined, capability?: string, gate?: readonly [string, string]) => void;
  onNote: (note: string) => void;
  onStore: (address: string) => void;
  onLanesNotice?: ((notice: LanesNotice | undefined) => void) | undefined;
};

export function PlanetView({ core, scene, places, wisps: live, selected, selectedCapability, highlighted, circled: circledList, circledContracts, onPick, onNote, onStore, mode = "forest", framing, sideOffset, aside = 0, surfaces, onControls, onPainted, library = true, onLibraryHung, frame, easeMoves = false, growth, recordedSessions, onLanesNotice }: PlanetViewProps) {
  const outlines = mode === "library";
  const shownSurfaces = useMemo(() => surfacesFor(surfaces, outlines), [surfaces, outlines]);
  const { cameraFraming, cameraOffset, setPose } = useCameraPose(framing, sideOffset);
  const layout = useMemo(() => sheetLayout(scene, places, frame), [scene, places, frame]);
  const moving = useMovingSpots(layout.spots, easeMoves), travelling = moving !== layout.spots;
  const roadless = useMemo(() => ({ ...layout.scene, links: [] }), [layout.scene]);
  const globe = useRef<Group>(null);
  const turned = useRef<{ rotation: Quaternion; centre?: [number, number, number] | undefined }>({ rotation: new Quaternion() });
  const onRotate = useCallback((next: Quaternion, at?: [number, number, number]) => {
    turned.current.rotation.copy(next);
    turned.current.centre = at;
    globe.current?.quaternion.copy(next);
    globe.current?.position.set(...(at ?? [0, 0, 0]));
  }, []);
  const [replayed, setReplayed] = useState<readonly SessionWisp[]>();
  const wisps = growth !== undefined && recordedSessions !== undefined ? replayed ?? [] : live;
  const tops = useMemo(() => memberTops(scene.parts ?? []), [scene.parts]);
  const claimed = useMemo(() => rolledToTops(claimTints(wisps), tops), [wisps, tops]);
  const pick = useMemo(() => pickResolved(onPick, tops), [onPick, tops]);
  const capabilities = useKept(useMemo(() => scene.islands.flatMap(({ land }) => land === undefined ? [] : land.territories.flatMap(({ capability }) => capability === undefined ? [] : [capability])), [scene]), JSON.stringify);
  const codePlaces = useMemo((): CodePlaces => ({ capabilities: new Set(capabilities) }), [capabilities]);
  const lighting = useCodeLighting(core, codePlaces);
  const lanes = useKept(useMemo(() => selectionLanes(scene, selected), [scene, selected]), JSON.stringify);
  const [gate, setGate] = useState<PickedGate>();
  useEffect(() => { setGate(picked => gateAfterSelection(picked, selected)); }, [selected]);
  const [seenDocks, setSeenDocks] = useState<ReadonlyMap<string, readonly IslandDock[]>>(NO_DOCKS_SEEN);
  const onDocks = useCallback((story: string, docks: readonly IslandDock[] | undefined) => setSeenDocks(seen => withDocks(seen, story, docks)), []);
  const kept = useSyncExternalStore(subscribeKept, keptVersion);
  const under = useMemo(() => seenDocks.size === 0 ? layout.under : sheetLayout(scene, places, frame, seenDocks).under,
    [layout, seenDocks, scene, places, frame, kept]);
  const detail = useMemo(() => new DetailStore(), []);
  const opened = useMemo(() => new OpenedStore(), []);
  const partsOf = useMemo(() => partsByStory(scene.parts), [scene.parts]);
  const underSheet = useMemo((): CoreUnderSheet => ({ ...under, selected }), [under, selected]);
  const links = useKept(layout.scene.links ?? NO_LINKS, JSON.stringify);
  const circled = useKept(useMemo(() => rolledToTops(ringedCapabilities(circledList, circledContracts, scene.contracts ?? []), tops), [circledList, circledContracts, scene.contracts, tops]),
    (ringed) => ringed === undefined ? "none" : JSON.stringify([...ringed].sort()));
  const rung = useKept(useMemo(() => rungLinks(scene.edges ?? [], circledContracts), [scene.edges, circledContracts]), (links) => links === undefined ? "none" : JSON.stringify([...links]));
  const pins = useKept(scene.pins ?? NO_PINS, JSON.stringify);
  const overlays = useCallback((island: Island, descriptors: readonly Descriptor3D[], coast: readonly (readonly { x: number; z: number }[])[], docks: readonly IslandDock[] | undefined) => {
    const laidBy = docks;
    const local = { ...island, x: 0, z: 0 };
    const emphasis = shownSurfaces.sessionTints && highlighted?.length ? (highlighted.includes(island.story) ? "held" : "dimmed") : undefined;
    return <>
      {island.land !== undefined && layout.spots.has(island.story) && <Territories story={island.story} land={island.land} coast={coast} links={links} docks={laidBy} claimed={claimed} radius={layout.radius}
        lighting={lighting} surfaces={shownSurfaces} gate={gate?.story === island.story ? gate.pick : undefined}
        picked={island.story === selected ? pickedOnTops(selectedCapability, tops) : undefined} selection={island.story === selected ? selectedCapability : undefined} circled={circled} rung={rung} detail={detail} opened={opened} parts={partsOf.get(island.story)} />}
      <SessionIslandEmphasis emphasis={emphasis} />
      {emphasis === "held" && <SelectionRing island={local} descriptors={descriptors} onGlobe emphasis />}
      {shownSurfaces.nameplates && <Nameplates island={island} spot={layout.spots.get(island.story)!} coast={coast} links={links} docks={laidBy} radius={layout.radius} selected={selected} dimmed={emphasis === "dimmed"} claimed={claimed} detail={detail} opened={opened} />}
      {shownSurfaces.nameplates && pins.length > 0 && <IslandPins island={island} coast={coast} links={links} docks={laidBy} radius={layout.radius} pins={pins} detail={detail} opened={opened} />}
      <SelectionRing island={island.story === selected ? local : undefined} descriptors={descriptors} onGlobe />
      <DocksSeen story={island.story} docks={docks} onDocks={onDocks} />
    </>;
  }, [wisps, claimed, selected, highlighted, circled, rung, layout.spots, layout.radius, lighting, shownSurfaces, links, gate, selectedCapability, tops, detail, onDocks, opened, partsOf, pins]);
  const storeChildren = useCallback((address: string, at: readonly [number, number, number]) => shownSurfaces.nameplates && <StorePins address={address} at={at} pins={pins} detail={detail} />,
    [pins, detail, shownSurfaces.nameplates]);
  const titles = useMemo(() => new Map(scene.islands.map(i => [i.story, i.title])), [scene]);
  const floor = useCallback((size: { width: number; height: number }) => sheetOpening(layout.extent, size).framing, [layout.extent]);
  const inside = useMemo(() => library && <UnderTheGlass clear={outlines}><GrowingCore core={core} places={codePlaces} sheet={underSheet} growing={growth !== undefined} onHung={onLibraryHung} /></UnderTheGlass>,
    [library, outlines, core, codePlaces, underSheet, growth, onLibraryHung]);
  const storeSpots = useMemo(() => new Map(layout.stores.map(store => [store.address, store.spot])), [layout.stores]);
  return <PlanetWorldCanvas scene={travelling ? roadless : layout.scene} spots={moving} storeSpots={storeSpots} storeChildren={storeChildren} radius={layout.radius}
    surface surfaces={shownSurfaces} framing={cameraFraming} floor={floor} sideOffset={cameraOffset} sheet={layout.extent} hollow={outlines}
    globe={globe} offset={turned.current.centre} inside={inside}
    rotation={turned.current.rotation.toArray()} plateChildren={overlays} lanes={lanes} growth={growth} onLanesNotice={onLanesNotice}>
    <Navigation islands={layout.islands} spots={moving} radius={layout.radius} titles={titles}
      rotation={turned.current.rotation} onRotate={onRotate} onPose={setPose} onControls={onControls} onPick={pick} onGate={setGate} onNote={onNote} onStore={onStore} mode={mode} sheet={layout.extent} arcSelected={circledList !== undefined}
      sideOffset={sideOffset ?? 0} aside={aside} selected={selected}
      showFailures={shownSurfaces.grounds || shownSurfaces.territories !== false || shownSurfaces.nameplates || shownSurfaces.roads} />
    <NameplateCrowd selected={selected} aside={aside} />
    <DetailFeed detail={detail} opened={opened} mode={mode} aside={aside} />
    <CompiledAtLoad under={underSheet} />
    {onPainted !== undefined && <PaintedReport scene={scene} circled={circledList} circledContracts={circledContracts} onPainted={onPainted} />}
    {growth !== undefined && recordedSessions !== undefined && <ReplaySessions recorded={recordedSessions} onWisps={setReplayed} />}
  </PlanetWorldCanvas>;
}

function useCameraPose(framing: number | undefined, sideOffset: number | undefined) {
  const [cameraFraming, setFraming] = useState(framing);
  const [cameraOffset, setOffset] = useState(sideOffset);
  const previousFraming = useRef(framing);
  const previousOffset = useRef(sideOffset);
  useEffect(() => {
    if (previousFraming.current === framing) return;
    previousFraming.current = framing;
    setFraming(framing);
  }, [framing]);
  useEffect(() => {
    if (previousOffset.current === sideOffset) return;
    previousOffset.current = sideOffset;
    setOffset(sideOffset);
  }, [sideOffset]);
  const setPose = useCallback((pose: GlobePose) => { setFraming(pose.framing); setOffset(pose.sideOffset); }, []);
  return { cameraFraming, cameraOffset, setPose };
}

function partsByStory(all: readonly SceneParts[] | undefined): ReadonlyMap<string, SceneParts[]> {
  const by = new Map<string, SceneParts[]>();
  for (const parts of all ?? []) by.set(parts.story, [...by.get(parts.story) ?? [], parts]);
  return by;
}

function DocksSeen({ story, docks: given, onDocks }: { story: string; docks: readonly IslandDock[] | undefined; onDocks: (story: string, docks: readonly IslandDock[] | undefined) => void }) {
  const docks = useKept(given, (docks) => JSON.stringify(docks ?? null));
  useEffect(() => { onDocks(story, docks); }, [story, docks, onDocks]);
  return null;
}

function DetailFeed({ detail, opened, mode, aside }: { detail: DetailStore; opened: OpenedStore; mode: ForestMode; aside: number }) {
  const last = useRef({ eye: "", at: -Infinity });
  useFrame(({ camera, size, scene, clock }) => {
    detail.zoom(sheetEyeZoom(camera, size));
    if (!opensAt(detail.get(), mode)) { opened.open(undefined); return; }
    const eye = camera.matrixWorld.elements.join(), now = clock.getElapsedTime();
    if (!readsUnder(now, eye, last.current)) return;
    last.current = { eye, at: now };
    const box = { left: 0, top: 0, width: size.width, height: size.height };
    opened.open(openedAt(detail.get(), pickGlobe(scene, camera, box, { x: Math.max(0, size.width - aside) / 2, y: size.height / 2 }, mode), mode));
  });
  return null;
}

function CompiledAtLoad({ under }: { under: CoreUnderSheet }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    const frame = requestAnimationFrame(() => gl.compile(scene, camera));
    return () => cancelAnimationFrame(frame);
  }, [gl, scene, camera, under]);
  return null;
}

function PaintedReport({ scene, circled, circledContracts, onPainted }: { scene: ForestScene; circled: readonly string[] | undefined; circledContracts: readonly string[] | undefined;
  onPainted: (scene: ForestScene, circled: readonly string[] | undefined, circledContracts: readonly string[] | undefined) => void }) {
  const invalidate = useThree(state => state.invalidate);
  const reported = useRef<{ scene: ForestScene; circled: readonly string[] | undefined; circledContracts: readonly string[] | undefined }>(undefined);
  useEffect(() => { invalidate(); }, [scene, circled, circledContracts, invalidate]);
  useFrame(() => {
    const last = reported.current;
    if (last?.scene === scene && sameNames(last.circled, circled) && sameNames(last.circledContracts, circledContracts)) return;
    reported.current = { scene, circled, circledContracts };
    queueMicrotask(() => onPainted(scene, circled, circledContracts));
  });
  return null;
}

function ReplaySessions({ recorded, onWisps }: { recorded: readonly { at: string; wisps: readonly SessionWisp[] }[]; onWisps: (wisps: readonly SessionWisp[]) => void }) {
  const growth = usePlanetGrowth();
  const stages = useMemo(() => recorded.map(({ at, wisps }) => ({ at: growth.moment(at), wisps })), [recorded, growth]);
  const shown = useRef<readonly SessionWisp[]>(undefined);
  useFrame(() => {
    const now = replayWisps(stages, growth.now());
    if (now !== shown.current) { shown.current = now; onWisps(now); }
  });
  return null;
}

function useMovingSpots(spots: ReadonlyMap<string, FacingIsland["spot"]>, ease: boolean): ReadonlyMap<string, FacingIsland["spot"]> {
  const target = useRef(spots), drawn = useRef(spots), move = useRef<{ from: ReadonlyMap<string, FacingIsland["spot"]>; start: number }>(undefined);
  const [, setTick] = useState(0);
  if (target.current !== spots) {
    const from = drawn.current;
    const moved = [...spots].some(([story, spot]) => { const old = from.get(story); return old !== undefined && (old.x !== spot.x || old.y !== spot.y || old.z !== spot.z); });
    move.current = ease && moved && !reducedMotion() ? { from, start: performance.now() } : undefined;
    target.current = spots;
  }
  const playing = move.current;
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function next() {
      setTick(tick => tick + 1);
      if (performance.now() - playing.start < MOVE_SECONDS * 1000) frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  const progress = playing ? (performance.now() - playing.start) / (MOVE_SECONDS * 1000) : 1;
  if (playing && progress >= 1) move.current = undefined;
  drawn.current = progress >= 1 ? spots : movingSpots(playing!.from, spots, progress);
  return drawn.current;
}

function GrowingCore({ growing, ...props }: Omit<Parameters<typeof KnowledgeGlobePoints>[0], "growth"> & { growing: boolean }) {
  const growth = usePlanetGrowth();
  return <KnowledgeGlobePoints {...props} growth={growing ? growth : undefined} />;
}


const NO_LINKS: readonly Link[] = [];
const NO_PINS: readonly PinReading[] = [];
const NO_DOCKS_SEEN: ReadonlyMap<string, readonly IslandDock[]> = new Map();

export { NAVIGATION_SEAM, type CapturedNavigation } from "./sheet-navigation-view.js";
