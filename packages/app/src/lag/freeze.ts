import type { Freeze, LagReading } from "./bridge.js";

export const FREEZE_MS = 200;

export const freezeReading = (longestFrame: number, freeze: Freeze): LagReading =>
  ({ name: "freeze", response: 0, longFrames: longestFrame === 0 ? 0 : 1, longestFrame, settled: 0, progress: false, freeze });
