import type { LagAction } from "@storytree/map-renderer/actions";

import type { LagReading } from "./bridge.js";

export const opensTheApp = (action: LagAction): boolean => action.perform.some((step) => step.kind === "start");

export interface StartFacts {
  smoke: boolean;
  startCheck: boolean;
  callbackCheck: boolean;
  background: boolean;
}

export const recordsLag = (start: StartFacts, recorder?: string): boolean =>
  !(start.smoke || start.startCheck || start.callbackCheck || recorder === "off");

export function startReading({ start, recorder, record }: { start: StartFacts; recorder?: string | undefined; record(readings: LagReading[]): Promise<void> }) {
  let over = !recordsLag(start, recorder) || start.background;
  const marks = new Map<string, number>();
  let settle: { kept: boolean; ms: number } | undefined;
  return {
    mark(name: string, ms: number): void {
      if (over) return;
      const at = Math.round(ms);
      marks.set(name, at);
      if (name === "start settled kept" || name === "start settled fresh") settle ??= { kept: name === "start settled kept", ms: at };
      const appReady = marks.get("app ready"), libraryOpen = marks.get("library open"), windowReady = marks.get("window ready to show");
      if (settle === undefined || appReady === undefined || libraryOpen === undefined || windowReady === undefined) return;
      over = true;
      void record([{ name: "open-app", response: 0, longFrames: 0, longestFrame: 0, settled: settle.ms, progress: true, start: { kept: settle.kept, appReady, libraryOpen, windowReady } }]);
    },
    abandon(): void {
      if (settle === undefined) over = true;
    },
  };
}
