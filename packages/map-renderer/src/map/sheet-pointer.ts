import type { RootState } from "@react-three/fiber";
import type { RefObject } from "react";
import type { GlobeTurn } from "./never-hidden.js";
import type { createGlobeGuide } from "./globe-guide.js";
import { drawnNames, nameplateAt } from "./nameplates.js";
import { answerFeedbackPicks, feedbackPick, globeHover, ignoresClick, isGlobeDrag, oncePerFrame, pickClick, type ForestMode } from "./planet-navigation.js";
import { sheetDrag, sheetTwist } from "./sheet-navigation.js";

export type Point = { x: number; y: number };
export type Hover = { title: string; detail?: string; x: number; y: number };
export type GlobeGuide = ReturnType<typeof createGlobeGuide>;

type Down = { x: number; y: number; id: number; dragged: boolean; last: Point; spin: boolean };
type Session = { down: Down | undefined; fingers: Map<number, Point>; cleared: number; stopped: boolean };

export type PointerEnv = {
  three: Pick<RootState, "camera" | "gl" | "scene">;
  modeNow: RefObject<ForestMode>;
  arcNow: RefObject<boolean>;
  guide: RefObject<GlobeGuide | undefined>;
  turn: RefObject<GlobeTurn>;
  titles: ReadonlyMap<string, string>;
  holdTilt: () => void;
  touch: (moved: boolean) => void;
  spinBy: (clockwise: number) => void;
  spinTiltBy: (drag: Point) => void;
  panBy: (drag: Point, from: Point) => GlobeTurn;
  middleOfView: () => Point;
  turnTo: (turn: GlobeTurn) => void;
  onPick: (story: string | undefined, capability?: string, gate?: readonly [string, string]) => void;
  onGate: (gate: ReturnType<typeof pickClick>["gate"]) => void;
  onNote: (note: string) => void;
  onStore: (address: string) => void;
  setHover: (hover: Hover | undefined) => void;
};

export function bindPointer(env: PointerEnv): () => void {
  const { three: { gl, scene, camera }, modeNow, titles, holdTilt, onGate } = env;
  const element = gl.domElement;
  const session: Session = { down: undefined, fingers: new Map(), cleared: 0, stopped: false };
  const hover = hoverFeedback(env, session, element);
  const dragTo = oncePerFrame((next: GlobeTurn): void => { if (!session.stopped) env.turnTo(next); });
  const onDown = (event: PointerEvent): void => {
    holdTilt();
    if (event.pointerType === "touch") {
      session.fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (session.fingers.size > 1) { session.down = undefined; hover.clear(); return; }
    }
    const kind = sheetDrag(event);
    session.down = kind !== undefined ? { x: event.clientX, y: event.clientY, id: event.pointerId, dragged: false, last: { x: event.clientX, y: event.clientY }, spin: kind === "spin" } : undefined;
    if (session.down !== undefined) element.setPointerCapture?.(event.pointerId);
    hover.clear();
  };
  const onCancel = (event: PointerEvent): void => { session.fingers.delete(event.pointerId); session.down = undefined; hover.clear(); };
  const onMove = (event: PointerEvent): void => {
    if (session.fingers.size > 1 && session.fingers.has(event.pointerId)) { twoFingers(env, session, event, dragTo); return; }
    if (session.fingers.has(event.pointerId)) session.fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if ((event.buttons & 4) !== 0) { env.guide.current!.cancel(); env.touch(true); }
    if (session.down !== undefined) { dragging(env, session, element, event, dragTo, hover.clear); return; }
    hover.at({ event, at: session.cleared });
  };
  const onUp = (event: PointerEvent): void => {
    const from = session.down, twisted = session.fingers.size > 1;
    session.fingers.delete(event.pointerId);
    session.down = undefined;
    if (twisted || from === undefined || from.id !== event.pointerId || from.dragged || from.spin || isGlobeDrag(from, { x: event.clientX, y: event.clientY })) return;
    hover.clear();
    pickedAt(env, element, event);
  };
  const onWheel = (event: WheelEvent): void => {
    env.guide.current!.cancel(); hover.clear();
    env.touch(true);
    if (event.deltaX !== 0) dragTo(env.turn.current = env.panBy({ x: -event.deltaX, y: 0 }, env.middleOfView()));
  };
  const onMenu = (event: MouseEvent): void => { event.preventDefault(); };
  const stopFeedbackPicks = answerFeedbackPicks(element, (cursor) => feedbackPick(scene, camera, element.getBoundingClientRect(), cursor, modeNow.current, titles));
  element.addEventListener("pointerdown", onDown);
  element.addEventListener("pointerup", onUp);
  element.addEventListener("pointermove", onMove);
  element.addEventListener("pointerleave", onCancel);
  element.addEventListener("pointercancel", onCancel);
  element.addEventListener("wheel", onWheel, { passive: true });
  element.addEventListener("contextmenu", onMenu);
  hover.clear();
  return () => {
    session.stopped = true;
    element.removeEventListener("pointerdown", onDown);
    stopFeedbackPicks();
    element.removeEventListener("pointerup", onUp);
    element.removeEventListener("pointermove", onMove);
    element.removeEventListener("pointerleave", onCancel);
    element.removeEventListener("pointercancel", onCancel);
    element.removeEventListener("wheel", onWheel);
    element.removeEventListener("contextmenu", onMenu);
    element.style.cursor = "";
  };
}

function hoverFeedback({ three: { scene, camera }, modeNow, setHover }: PointerEnv, session: Session, element: HTMLElement) {
  const clear = (): void => { session.cleared++; setHover(undefined); element.style.cursor = ""; };
  const at = oncePerFrame(({ event, at }: { event: PointerEvent; at: number }): void => {
    if (session.stopped || at !== session.cleared || session.down !== undefined) return;
    const box = element.getBoundingClientRect();
    const { cursor, title, detail } = globeHover(scene, camera, box, { x: event.clientX, y: event.clientY }, modeNow.current);
    element.style.cursor = cursor;
    setHover(title === undefined ? undefined : { title, ...(detail === undefined ? {} : { detail }), x: Math.max(8, Math.min(box.width - (detail === undefined ? 220 : 280), event.clientX - box.left + 12)), y: event.clientY - box.top + 14 });
  });
  return { clear, at };
}

function twoFingers(env: PointerEnv, session: Session, event: PointerEvent, dragTo: (turn: GlobeTurn) => void): void {
  const { fingers } = session;
  const pair = (): [Point, Point] => { const [a, b] = [...fingers.values()]; return [a!, b!]; };
  const before = pair();
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  env.guide.current!.cancel();
  env.spinBy(sheetTwist(before, pair()));
  const after = pair();
  env.spinTiltBy({ x: 0, y: (after[0].y + after[1].y - before[0].y - before[1].y) / 2 });
  dragTo(env.turn.current);
}

function dragging(env: PointerEnv, session: Session, element: HTMLElement, event: PointerEvent, dragTo: (turn: GlobeTurn) => void, clearHover: () => void): void {
  const down = session.down!;
  if (event.pointerId !== down.id) return;
  down.dragged ||= isGlobeDrag(down, { x: event.clientX, y: event.clientY });
  env.touch(true);
  env.guide.current!.cancel();
  const drag = { x: event.clientX - down.last.x, y: event.clientY - down.last.y };
  if (down.spin) env.spinTiltBy(drag);
  else { const box = element.getBoundingClientRect(); env.turn.current = env.panBy(drag, { x: down.last.x - box.left, y: down.last.y - box.top }); }
  dragTo(env.turn.current);
  down.last = { x: event.clientX, y: event.clientY };
  clearHover();
}

function pickedAt(env: PointerEnv, element: HTMLElement, event: PointerEvent): void {
  const { scene, camera } = env.three, mode = env.modeNow.current;
  const named = mode === "forest" && element.parentElement !== null ? nameplateAt(drawnNames(element.parentElement), { x: event.clientX, y: event.clientY }) : undefined;
  if (named !== undefined) { env.onGate(undefined); env.onPick(named.story, named.capability); return; }
  const clicked = pickClick(scene, camera, element.getBoundingClientRect(), { x: event.clientX, y: event.clientY }, mode);
  if (ignoresClick(clicked, env.arcNow.current)) return;
  env.onGate(clicked.gate);
  const hit = clicked.hit;
  if (hit?.kind === "note") env.onNote(hit.id);
  else if (hit?.kind === "store") env.onStore(hit.id);
  else env.onPick(hit?.id, hit?.capability ?? hit?.within, hit?.gate);
}
