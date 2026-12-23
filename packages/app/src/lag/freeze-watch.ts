import { monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";

import type { LagReading } from "./bridge.js";
import { FREEZE_MS, freezeReading } from "./freeze.js";
import { recordsLag, type StartFacts } from "./start.js";

const RESOLUTION_MS = 20;
const READ_EVERY_MS = 1_000;
const HAND_OVER_EVERY_MS = 30_000;

export interface FreezeWatchOptions {
  start: StartFacts;
  recorder?: string | undefined;
  record(readings: LagReading[]): Promise<void>;
  power: { on(event: "suspend" | "resume", listener: () => void): unknown };
  delay?: Pick<IntervalHistogram, "max" | "enable" | "disable" | "reset">;
}

type WatchedWindow = { on(event: "unresponsive", listener: () => void): unknown };

export function watchFreezes({ start, recorder, record, power, delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS }) }: FreezeWatchOptions) {
  if (!recordsLag(start, recorder)) return { window(_window: WatchedWindow): void {}, stop: (): Promise<void> => Promise.resolve() };
  let held: LagReading[] = [];
  let stopped = false;
  let writing = Promise.resolve();
  const handOver = () => {
    if (held.length === 0) return;
    const batch = held;
    held = [];
    const write = record(batch).catch(() => {});
    writing = writing.then(() => write);
  };
  const read = () => {
    const longest = delay.max / 1e6 - RESOLUTION_MS;
    if (longest < FREEZE_MS) return;
    held.push(freezeReading(Math.round(longest), { side: "main", kind: "stall" }));
    delay.reset();
  };
  delay.enable();
  power.on("suspend", () => delay.disable());
  power.on("resume", () => {
    delay.reset();
    delay.enable();
  });
  const timers = [setInterval(read, READ_EVERY_MS).unref(), setInterval(handOver, HAND_OVER_EVERY_MS).unref()];
  return {
    window(window: WatchedWindow): void {
      window.on("unresponsive", () => {
        if (stopped) return;
        held.push(freezeReading(0, { side: "main", kind: "unresponsive" }));
        handOver();
      });
    },
    stop(): Promise<void> {
      stopped = true;
      for (const timer of timers) clearInterval(timer);
      read();
      delay.disable();
      handOver();
      return writing;
    },
  };
}
