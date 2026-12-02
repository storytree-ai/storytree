import { useLayoutEffect, useState } from "react";
import type { GlobeTurn } from "@storytree/forest";
import { Overlay } from "@storytree/forest-world/planet";
import type { ForestMode } from "./planet-navigation.js";
import type { Hover } from "./sheet-pointer.js";

export type ScreenMarker = { story: string; turn: GlobeTurn; left: number; top: number; pointer?: string; colour?: string };
export type Compass = { reading: number; follow?: ((reading: number) => void) | undefined };

type OverlayProps = {
  hover: Hover | undefined;
  mode: ForestMode;
  markers: readonly ScreenMarker[];
  titles: ReadonlyMap<string, string>;
  away: boolean;
  aside: number;
  compass: Compass;
  onShow: (marker: ScreenMarker) => void;
  onHome: () => void;
};

export function NavigationOverlay({ hover, mode, markers, titles, away, aside, compass, onShow, onHome }: OverlayProps) {
  return <Overlay fullscreen calculatePosition={pinnedToCanvas} zIndexRange={[40, 40]} style={{ pointerEvents: "none" }}>
    {hover !== undefined && <span role="tooltip" className={`knowledge-tooltip${hover.detail === undefined ? "" : " with-detail"}`} style={{ position: "absolute", left: hover.x, top: hover.y }}>
      {hover.detail === undefined ? hover.title : <><strong>{hover.title}</strong><span className="knowledge-tooltip-detail">{hover.detail}</span></>}
    </span>}
    {mode === "forest" && markers.map(marker => marker.pointer !== undefined ? <button key={`pointer:${marker.pointer}`} type="button" className="planet-edge-marker planet-edge-pointer"
      data-pointer={marker.pointer}
      style={{ left: marker.left, top: marker.top, borderColor: marker.colour, color: marker.colour }}
      title={`${titles.get(marker.story)} · a session points your eye here`}
      aria-label={`Show where a session points: ${titles.get(marker.story)}`}
      onClick={() => onShow(marker)}>◎</button> : <button key={marker.story} type="button" className="planet-edge-marker"
      data-failing-story={marker.story}
      style={{ left: marker.left, top: marker.top }}
      title={`${titles.get(marker.story)} · unhealthy (storytree verified)`}
      aria-label={`Show unhealthy story: ${titles.get(marker.story)}`}
      onClick={() => onShow(marker)}>!</button>)}
    {away && <button type="button" className="whole-map" style={aside > 0 ? { marginRight: aside } : undefined}
      title="Back to the whole map, as it opened (Home)" onClick={onHome}>Whole map</button>}
    <SheetCompass compass={compass} aside={aside} onHome={onHome} />
  </Overlay>;
}

function SheetCompass({ compass, aside, onHome }: { compass: Compass; aside: number; onHome: () => void }) {
  const [reading, setReading] = useState(compass.reading);
  useLayoutEffect(() => {
    compass.follow = setReading;
    setReading(compass.reading);
    return () => { compass.follow = undefined; };
  }, [compass]);
  const north = reading * Math.PI / 1800;
  const c = 32, r = 26, needle = 20, x = Math.cos(north), y = -Math.sin(north);
  const tip = { x: c + x * needle, y: c + y * needle }, tail = { x: c - x * needle * 0.7, y: c - y * needle * 0.7 };
  const side = { x: -y * 5, y: x * 5 };
  return <button type="button" className="planet-mini-globe sheet-compass" style={aside > 0 ? { marginRight: aside } : undefined}
    title="Face the starting way, back to the opening view (Home)" aria-label="Face the starting way, back to the opening view (Home)" onClick={onHome}>
    <svg viewBox="0 0 64 64" width={64} height={64} aria-hidden="true">
      <circle cx={c} cy={c} r={r} className="mini-globe-sea" />
      <polygon points={`${tip.x},${tip.y} ${c + side.x},${c + side.y} ${c - side.x},${c - side.y}`} className="sheet-compass-north" />
      <polygon points={`${tail.x},${tail.y} ${c + side.x},${c + side.y} ${c - side.x},${c - side.y}`} className="sheet-compass-south" />
      <text x={c + x * (r - 1)} y={c + y * (r - 1)} className="mini-globe-label" textAnchor="middle" dominantBaseline="central">N</text>
    </svg>
  </button>;
}

const pinnedToCanvas = (_object: unknown, _camera: unknown, size: { width: number; height: number }) => [size.width / 2, size.height / 2];
