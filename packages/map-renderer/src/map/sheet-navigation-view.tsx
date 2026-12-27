import { useFrame, useThree, type RootState } from "@react-three/fiber";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Group, Quaternion, Vector3, type Object3D } from "three";
import type { FacingIsland, GlobeTurn } from "./never-hidden.js";
import { PLATE_CLEARANCE, SHEET_RADIUS, sheetEyeZoom, type SheetExtent } from "@storytree/forest-world/planet";
import { createGlobeGuide, type GlobePose, type PlacedGlobeControls } from "./globe-guide.js";
import { createGlobeAside, framedOnResize, islandCanvasX, type AsidePose } from "./globe-aside.js";
import { focusRotation, markersApart, markerSpot, type ForestMode, type PickedGate } from "./planet-navigation.js";
import { compassNorth, libraryTilt, opensBare, seesUnderside, sheetHome, sheetKept, sheetKey, sheetKeyPan, sheetMarkers, sheetOpening, sheetPan, sheetPanUnder, sheetSpin, sheetSpinTilt, sheetTilted, sheetTiltBy, sheetUnder, SHEET_OPENING_TILT, TILT_STEP } from "./sheet-navigation.js";
import { NavigationOverlay, type Compass, type ScreenMarker } from "./sheet-overlay.js";
import { bindPointer, type GlobeGuide, type Hover, type Point, type PointerEnv } from "./sheet-pointer.js";
import { reducedMotion } from "./island-overlays.js";
import { markerKeepOut } from "./nameplates.js";

export const NAVIGATION_SEAM = "__storytreeCaptureNavigation";
export type CapturedNavigation = { rotation: Quaternion; onRotate: (rotation: Quaternion, offset?: [number, number, number]) => void };

type Three = Pick<RootState, "camera" | "gl" | "scene" | "size" | "invalidate">;
type Opening = { framing: number; sideOffset: number };
type Host = {
  camera: Three["camera"]; scene: Three["scene"]; size: Three["size"]; radius: number; onPose: (pose: GlobePose) => void; turnTo: (turn: GlobeTurn) => void;
  invalidate: () => void; opening: Opening; sheet: SheetExtent; spinTo: (to: number, seconds: number) => void; tiltTo: (to: number, seconds: number) => void;
};
type Away = { away: boolean; touch: (moved: boolean) => void; touched: RefObject<boolean>; opened: RefObject<boolean> };
type Turning = { turn: RefObject<GlobeTurn>; tilt: RefObject<number>; heading: RefObject<number>; turnTo: (next: GlobeTurn) => void; posed: () => Object3D };
type Tilting = { tilting: RefObject<{ frame: number; to: number }>; tiltTo: (to: number, seconds: number) => void; holdTilt: () => void };
type Spinning = { spinning: RefObject<{ frame: number; to: number }>; spinTo: (to: number, seconds: number) => void; spinTiltBy: (drag: Point) => void; spinBy: (clockwise: number) => void };
type Guiding = { read: () => GlobePose; guide: RefObject<GlobeGuide | undefined>; controls: RefObject<PlacedGlobeControls | undefined>; guideFrameAt: RefObject<number>; placedAside: RefObject<number> };
type Aside = RefObject<ReturnType<typeof createGlobeAside> | undefined>;
type Spots = ReadonlyMap<string, FacingIsland["spot"]>;

type NavigationProps = {
  arcSelected?: boolean;
  onGate: (gate: PickedGate | undefined) => void;
  onPose: (pose: GlobePose) => void;
  sheet: SheetExtent;
  aside: number;
  selected: string | undefined;
  sideOffset: number;
  onControls: ((controls: PlacedGlobeControls | undefined) => void) | undefined;
  showFailures: boolean;
  mode: ForestMode;
  radius: number;
  islands: readonly FacingIsland[];
  spots: Spots;
  titles: ReadonlyMap<string, string>;
  rotation: Quaternion;
  onRotate: (rotation: Quaternion, offset?: [number, number, number]) => void;
  onPick: (story: string | undefined, capability?: string, gate?: readonly [string, string]) => void;
  onNote: (note: string) => void;
  onStore: (address: string) => void;
};

export function Navigation({ islands, spots, radius, titles, rotation, onRotate, onPose, onControls, onPick, onGate, onNote, onStore, mode, showFailures, sideOffset, aside, selected, sheet, arcSelected = false }: NavigationProps) {
  const { camera, gl, scene, size, invalidate } = useThree();
  const rotate = useCallback((next: Quaternion, at?: [number, number, number]) => { onRotate(next, at); invalidate(); }, [onRotate, invalidate]);
  (globalThis as { [NAVIGATION_SEAM]?: (navigation: CapturedNavigation) => void })[NAVIGATION_SEAM]?.({ rotation, onRotate: rotate });
  const opening = { framing: sheetOpening(sheet, size).framing, sideOffset };
  const { away, touch, touched, opened } = useAway();
  const modeNow = useRef(mode);
  modeNow.current = mode;
  const arcNow = useRef(arcSelected);
  arcNow.current = arcSelected;
  const compass = useRef<Compass>({ reading: 0 });
  const turning = useTurning(camera, rotate);
  const tilting = useTilting(turning, invalidate, mode, touch, opened);
  const spinning = useSpinning(turning, tilting, invalidate, touch);
  const { turn, turnTo } = turning;
  const hosted: Host = { camera, scene, size, radius, onPose, turnTo, invalidate, opening, sheet, spinTo: spinning.spinTo, tiltTo: tilting.tiltTo };
  const host = useRef(hosted);
  host.current = hosted;
  const guiding = useGuiding(host, turning, { opened, touch }, aside);
  const { guide, controls, guideFrameAt } = guiding;
  const besideAside: Aside = useRef(undefined);
  besideAside.current ??= createGlobeAside(() => host.current.opening, { fit: false });
  useOpeningSheet({ host, turning, touched, opened, islands, mode, besideAside });
  useResizedSheet({ host, turning, guiding, touched, besideAside, aside, selected });
  useKeptPlace(turning, guiding, touched, spots);
  const { goHome, panBy, middleOfView } = usePanning({ host, turning, spinning, tilting, guiding, touch, besideAside });
  useSheetKeys({ host, turning, spinning, tilting, guiding, touch, goHome, panBy, middleOfView });
  useEffect(() => {
    onControls?.(controls.current);
    return () => { onControls?.(undefined); };
  }, [onControls]);
  useEffect(() => () => guide.current!.cancel(), []);
  const markers = useEdgeMarkers({ three: { camera, gl, scene, size }, guiding, turning, compass, islands, mode, showFailures });
  const hover = usePointer({ three: { camera, gl, scene }, modeNow, arcNow, guide, turn, titles, holdTilt: tilting.holdTilt, touch, spinBy: spinning.spinBy, spinTiltBy: spinning.spinTiltBy, panBy, middleOfView, turnTo, onPick, onGate, onNote, onStore }, sheet);
  const show = (marker: ScreenMarker): void => {
    guide.current!.cancel();
    if (!controls.current!.stop({ target: { kind: "story", story: marker.story } })) turnTo(marker.turn);
  };
  return <NavigationOverlay hover={hover} mode={mode} markers={markers} titles={titles} away={away} aside={aside} compass={compass.current} onShow={show} onHome={() => goHome.current!()} />;
}

function useAway(): Away {
  const opened = useRef(false);
  const touched = useRef(false);
  const [away, setAway] = useState(false);
  const touch = (moved: boolean): void => { touched.current = moved; setAway(moved); };
  return { away, touch, touched, opened };
}

function useTurning(camera: Three["camera"], rotate: (next: Quaternion, at?: [number, number, number]) => void): Turning {
  const turn = useRef<GlobeTurn>({ yaw: 0, pitch: 0 });
  const tilt = useRef(SHEET_OPENING_TILT);
  const heading = useRef(0);
  const turnTo = useCallback((next: GlobeTurn) => {
    turn.current = next;
    const turned = sheetTilted(focusRotation(next, camera.quaternion), camera.quaternion, tilt.current, heading.current);
    rotate(turned.quaternion, turned.position.toArray());
  }, [camera, rotate]);
  const posed = (): Object3D => {
    const group = new Group(), turned = sheetTilted(focusRotation(turn.current, camera.quaternion), camera.quaternion, tilt.current, heading.current);
    group.quaternion.copy(turned.quaternion);
    group.position.copy(turned.position);
    return group;
  };
  return { turn, tilt, heading, turnTo, posed };
}

function useTilting({ tilt, turn, turnTo }: Turning, invalidate: () => void, mode: ForestMode, touch: (moved: boolean) => void, opened: RefObject<boolean>): Tilting {
  const tilting = useRef({ frame: 0, to: tilt.current });
  const tiltTo = useCallback((to: number, seconds: number) => {
    cancelAnimationFrame(tilting.current.frame);
    tilting.current.to = to;
    if (reducedMotion() || seconds === 0) { tilt.current = to; turnTo(turn.current); invalidate(); return; }
    const from = tilt.current, start = performance.now();
    const step = (): void => {
      const t = Math.min(1, (performance.now() - start) / (seconds * 1000)), eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      tilt.current = from + (to - from) * eased;
      turnTo(turn.current);
      invalidate();
      if (t < 1) tilting.current.frame = requestAnimationFrame(step);
    };
    tilting.current.frame = requestAnimationFrame(step);
  }, [turnTo]);
  const holdTilt = (): void => { cancelAnimationFrame(tilting.current.frame); tilting.current.to = tilt.current; };
  useEffect(() => () => cancelAnimationFrame(tilting.current.frame), []);
  const lastMode = useRef(mode);
  useEffect(() => {
    if (mode === "library" && lastMode.current !== "library") {
      const to = libraryTilt(tilting.current.to);
      if (to !== tilting.current.to) { if (opened.current) touch(true); tiltTo(to, 0.6); }
    }
    lastMode.current = mode;
  }, [mode]);
  return { tilting, tiltTo, holdTilt };
}

function useSpinning({ turn, tilt, heading, turnTo }: Turning, { tilting, holdTilt }: Tilting, invalidate: () => void, touch: (moved: boolean) => void): Spinning {
  const spinning = useRef({ frame: 0, to: 0 });
  const spinTo = useCallback((to: number, seconds: number) => {
    cancelAnimationFrame(spinning.current.frame);
    spinning.current.to = to;
    touch(true);
    if (reducedMotion() || seconds === 0) { heading.current = to; turnTo(turn.current); invalidate(); return; }
    const from = heading.current, start = performance.now();
    const step = (): void => {
      const t = Math.min(1, (performance.now() - start) / (seconds * 1000)), eased = 1 - (1 - t) ** 3;
      heading.current = from + (to - from) * eased;
      turnTo(turn.current);
      invalidate();
      if (t < 1) spinning.current.frame = requestAnimationFrame(step);
    };
    spinning.current.frame = requestAnimationFrame(step);
  }, [turnTo]);
  const spinTiltBy = useCallback((drag: Point) => {
    cancelAnimationFrame(spinning.current.frame);
    holdTilt();
    const next = sheetSpinTilt(heading.current, tilt.current, drag);
    spinning.current.to = heading.current = next.heading;
    tilting.current.to = tilt.current = next.tilt;
    touch(true);
  }, []);
  const spinBy = useCallback((clockwise: number) => {
    cancelAnimationFrame(spinning.current.frame);
    spinning.current.to = heading.current = sheetSpin(heading.current, clockwise, seesUnderside(tilt.current));
    touch(true);
  }, []);
  useEffect(() => () => cancelAnimationFrame(spinning.current.frame), []);
  return { spinning, spinTo, spinTiltBy, spinBy };
}

function useGuiding(host: RefObject<Host>, { turn }: Turning, { opened, touch }: Pick<Away, "opened" | "touch">, aside: number): Guiding {
  const read = (): GlobePose => {
    const { camera: eye, size: viewport, radius: extent } = host.current;
    return { turn: { ...turn.current }, framing: Math.min(viewport.width, viewport.height) / (2 * sheetEyeZoom(eye, viewport) * extent),
      sideOffset: eye.view?.enabled ? -eye.view.offsetX : 0 };
  };
  const guide = useRef<GlobeGuide>(undefined);
  if (guide.current === undefined) guide.current = createGlobeGuide({
    world: () => host.current.scene,
    camera: () => host.current.camera,
    size: () => host.current.size,
    read,
    write: pose => { opened.current = true; host.current.turnTo(pose.turn); host.current.onPose(pose); },
    invalidate: () => host.current.invalidate(),
    opening: framing => sheetOpening(host.current.sheet, host.current.size, framing),
  });
  const controls = useRef<PlacedGlobeControls>(undefined);
  const guideFrameAt = useRef(0);
  const placedAside = useRef(aside);
  if (controls.current === undefined) controls.current = {
    stop: stop => { const started = guide.current!.stop(stop); if (started) { opened.current = true; touch(true); guideFrameAt.current = performance.now(); } return started; },
    position: target => guide.current!.position(target),
    positions: targets => guide.current!.positions(targets),
    cancel: () => guide.current!.cancel(),
    moving: () => guide.current!.moving(),
    notes: () => guide.current!.notes(),
    islands: () => guide.current!.islands(),
    aside: () => placedAside.current,
  };
  return { read, guide, controls, guideFrameAt, placedAside };
}

type SheetUse = { host: RefObject<Host>; turning: Turning; touched: RefObject<boolean>; opened: RefObject<boolean>; islands: readonly FacingIsland[]; mode: ForestMode; besideAside: Aside };

function useOpeningSheet({ host, turning, touched, opened, islands, mode, besideAside }: SheetUse): void {
  const { sheet, size, turnTo, onPose } = host.current;
  const { turn } = turning;
  useEffect(() => {
    if (opened.current || (islands.length === 0 && !opensBare(mode))) return;
    opened.current = true;
    openSheet();
  }, [islands, turnTo, mode]);
  const openSheet = (): void => {
    turnTo(sheetOpening(sheet, size).turn);
    onPose({ turn: turn.current, ...besideAside.current!.home(size) });
  };
  useEffect(() => { if (opened.current && !touched.current) openSheet(); }, [sheet.width, sheet.height]);
}

function useResizedSheet({ host, turning, guiding, touched, besideAside, aside, selected }: { host: RefObject<Host>; turning: Turning; guiding: Guiding; touched: RefObject<boolean>; besideAside: Aside; aside: number; selected: string | undefined }): void {
  const { camera, scene, size, sheet, onPose } = host.current;
  const { turn } = turning;
  const { read, guide, guideFrameAt, placedAside } = guiding;
  const drawn = useRef<{ pose: AsidePose; size: { width: number; height: number; left: number } }>(undefined);
  useFrame(() => { const { framing, sideOffset } = read(), { width, height, left } = host.current.size; drawn.current = { pose: { framing, sideOffset }, size: { width, height, left } }; });
  useLayoutEffect(() => {
    const kept = drawn.current && framedOnResize(drawn.current.pose, drawn.current.size, size);
    if (kept !== undefined) onPose({ turn: turn.current, ...kept });
  }, [size.width, size.height, size.left]);
  useEffect(() => { if (touched.current && guide.current!.reframe()) guideFrameAt.current = performance.now(); }, [sheet.width, sheet.height]);
  useEffect(() => {
    const moved = besideAside.current!.place(size, aside, guide.current!.heading(), islandCanvasX(scene, camera, selected, size.width));
    placedAside.current = aside;
    if (moved === undefined || !guide.current!.slide(moved.to, moved.glide && !reducedMotion() ? 600 : 0)) return;
    guideFrameAt.current = performance.now();
  }, [aside, size.width, size.height]);
}

function useKeptPlace({ turn, turnTo }: Turning, { guide }: Guiding, touched: RefObject<boolean>, spots: Spots): void {
  const drawn = useRef(spots);
  useLayoutEffect(() => {
    const from = drawn.current;
    drawn.current = spots;
    const move = (at: GlobeTurn): GlobeTurn => sheetKept(at, from, spots);
    if (!touched.current || !guide.current!.carry(move)) return;
    const next = move(turn.current);
    if (next !== turn.current) turnTo(next);
  }, [spots]);
}

type Panning = { goHome: RefObject<(() => void) | undefined>; panBy: (drag: Point, from: Point) => GlobeTurn; middleOfView: () => Point };

function usePanning({ host, turning, spinning, tilting, guiding, touch, besideAside }: { host: RefObject<Host>; turning: Turning; spinning: Spinning; tilting: Tilting; guiding: Guiding; touch: (moved: boolean) => void; besideAside: Aside }): Panning {
  const { turn, tilt, heading, posed } = turning;
  const { guide, guideFrameAt } = guiding;
  const middleOfView = (): Point => {
    const { camera: eye, size: viewport } = host.current, at = eye.position.clone().setLength(SHEET_RADIUS + PLATE_CLEARANCE).project(eye);
    return { x: (at.x + 1) * viewport.width / 2, y: (1 - at.y) * viewport.height / 2 };
  };
  const panBy = (drag: Point, from: Point): GlobeTurn => {
    const { camera: eye, size: viewport, sheet: extent } = host.current;
    const globe = posed(), grabbed = sheetUnder(eye, globe, turn.current, from, viewport, extent);
    const now = grabbed && sheetUnder(eye, globe, turn.current, { x: from.x + drag.x, y: from.y + drag.y }, viewport, extent);
    return grabbed !== undefined && now !== undefined ? sheetPanUnder(turn.current, grabbed, now, extent)
      : sheetPan(turn.current, drag, sheetEyeZoom(eye, viewport), extent, tilt.current, heading.current);
  };
  const goHome = useRef<() => void>(undefined);
  goHome.current = () => {
    const { sheet, size, spinTo, tiltTo } = host.current;
    const opening = sheetOpening(sheet, size).turn;
    const back = sheetHome(spinning.spinning.current.to);
    spinTo(back.heading, 0.6);
    tiltTo(back.tilt, 0.6);
    touch(false);
    if (!guide.current!.home({ turn: opening, ...besideAside.current!.home(size) })) return;
    guideFrameAt.current = performance.now();
  };
  return { goHome, panBy, middleOfView };
}

type KeysUse = { host: RefObject<Host>; turning: Turning; spinning: Spinning; tilting: Tilting; guiding: Guiding; touch: (moved: boolean) => void } & Panning;

function useSheetKeys({ host, turning, spinning, tilting, guiding, touch, goHome, panBy, middleOfView }: KeysUse): void {
  const { tilt } = turning;
  const { guide } = guiding;
  const keyPan = useRef({ held: new Set<string>(), frame: 0, at: 0 });
  useEffect(() => {
    const keys = keyPan.current;
    const panning = (): void => {
      const now = performance.now(), seconds = Math.min(0.1, (now - keys.at) / 1000);
      keys.at = now;
      if (keys.held.size === 0) { keys.frame = 0; return; }
      guide.current!.cancel();
      host.current.turnTo(panBy(sheetKeyPan(keys.held, seconds), middleOfView()));
      host.current.invalidate();
      keys.frame = requestAnimationFrame(panning);
    };
    const onKey = (event: KeyboardEvent): void => {
      const key = sheetKey(event);
      if (key === undefined) return;
      event.preventDefault();
      if (key.kind === "home") goHome.current!();
      else if (key.kind === "spin") { if (!event.repeat) { guide.current!.cancel(); host.current.spinTo(sheetSpin(spinning.spinning.current.to, key.by * Math.PI / 2, seesUnderside(tilt.current)), 0.35); } }
      else if (key.kind === "tilt") { guide.current!.cancel(); touch(true); host.current.tiltTo(sheetTiltBy(tilting.tilting.current.to, key.by * TILT_STEP), 0.25); }
      else {
        touch(true);
        keys.held.add(key.key);
        if (keys.frame === 0) { keys.at = performance.now(); keys.frame = requestAnimationFrame(panning); }
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => { keys.held.delete(event.key.toLowerCase()); };
    const onBlur = (): void => keys.held.clear();
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      cancelAnimationFrame(keys.frame);
      keys.frame = 0;
    };
  }, []);
}

function useEdgeMarkers({ three: { camera, gl, scene, size }, guiding, turning, compass, islands, mode, showFailures }: { three: Pick<Three, "camera" | "gl" | "scene" | "size">; guiding: Guiding; turning: Turning; compass: RefObject<Compass>; islands: readonly FacingIsland[]; mode: ForestMode; showFailures: boolean }): ScreenMarker[] {
  const { guide, guideFrameAt } = guiding;
  const lastMarkers = useRef("");
  const [markers, setMarkers] = useState<ScreenMarker[]>([]);
  useFrame(() => {
    const now = performance.now();
    guide.current!.frame(now - guideFrameAt.current);
    guideFrameAt.current = now;
    const drawn = (at: Vector3) => { at.project(camera); return { left: (at.x + 1) * size.width / 2, top: (1 - at.y) * size.height / 2 }; };
    const hidden: ScreenMarker[] = !showFailures ? [] : sheetMarkers(islands, island => drawn(scene.getObjectByName(`planet:${island.story}`)?.getWorldPosition(new Vector3()) ?? new Vector3()), size, mode);
    const reading = Math.round(compassNorth(turning.heading.current, seesUnderside(turning.tilt.current)) * 1800 / Math.PI);
    if (reading !== compass.current.reading) { compass.current.reading = reading; compass.current.follow?.(reading); }
    const host = gl.domElement.closest("[data-forest-mode]") ?? gl.domElement.parentElement;
    const keepOut = hidden.length === 0 || host === null ? [] : markerKeepOut(host, gl.domElement.getBoundingClientRect());
    const next = markersApart(hidden.map(marker => {
      const spot = markerSpot(marker, size, keepOut);
      return { story: marker.story, turn: marker.turn, left: Math.round(spot.left), top: Math.round(spot.top) };
    }), size, keepOut);
    const key = JSON.stringify(next);
    if (key !== lastMarkers.current) {
      lastMarkers.current = key;
      setMarkers(next);
    }
  });
  return markers;
}

function usePointer(env: Omit<PointerEnv, "setHover">, sheet: SheetExtent): Hover | undefined {
  const [hover, setHover] = useState<Hover>();
  const { three: { camera, gl, scene }, titles, onPick, onGate, onNote, onStore, turnTo, spinBy, spinTiltBy } = env;
  useEffect(() => bindPointer({ ...env, setHover }), [camera, gl, scene, titles, onPick, onGate, onNote, onStore, turnTo, sheet, spinBy, spinTiltBy]);
  return hover;
}
