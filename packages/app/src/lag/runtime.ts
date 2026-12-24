import { LAG_CHANNELS, type Freeze, type LagBridge } from "./bridge.js";
import { appendReadings, isReading, storytreeHome } from "./readings.js";

let writing: Promise<void> = Promise.resolve();

const keptFreeze = (freeze: Freeze): Freeze => freeze.side === "main" ? { side: freeze.side, kind: freeze.kind }
  : { side: freeze.side, surface: freeze.surface, ...(freeze.input === undefined ? {} : { input: { kind: freeze.input.kind, ago: freeze.input.ago } }) };

export function createLagRuntime(options: { home?: string; appVersion: string; now?: () => number }): LagBridge {
  const home = options.home ?? storytreeHome();
  return {
    recordLag(readings: unknown) {
      const kept = (Array.isArray(readings) ? readings.filter(isReading) : []).map(({ name, response, longFrames, longestFrame, settled, progress, size, frames, start, freeze }) =>
        ({ name, response, longFrames, longestFrame, settled, progress, ...(size === undefined ? {} : { size }),
          ...(frames === undefined ? {} : { frames: { p50: frames.p50, p95: frames.p95, max: frames.max, over: frames.over } }),
          ...(start === undefined ? {} : { start: { kept: start.kept, appReady: start.appReady, libraryOpen: start.libraryOpen, windowReady: start.windowReady } }),
          ...(freeze === undefined ? {} : { freeze: keptFreeze(freeze) }) }));
      writing = writing.then(() => appendReadings(home, kept, { version: options.appVersion, now: (options.now ?? Date.now)() }))
        .catch(() => { });
      return writing;
    },
  };
}

export interface LagPageFrame {
  readonly home: string;
  readonly appVersion: string;
}

export const lagPageAnswers = [(frame: LagPageFrame) => ({ channels: LAG_CHANNELS, answers: createLagRuntime({ home: frame.home, appVersion: frame.appVersion }) })];
