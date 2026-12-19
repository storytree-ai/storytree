import type { Step, StepFunction, StepPair } from "./steps.js";
import type { TwinFinder, TwinPair } from "./twins.js";

export type TwinPass = "both" | "description" | "steps";

export interface MergedStep {
  readonly weight: number;
  readonly overlap: number;
  readonly shared: readonly string[];
  readonly stepA: Step;
  readonly stepB: Step;
}

export interface MergedTwin {
  readonly a: StepFunction;
  readonly b: StepFunction;
  readonly pass: TwinPass;
  readonly similarity?: number;
  readonly found: readonly TwinFinder[];
  readonly step?: MergedStep;
}

const placeOf = ({ file, line, endLine, name }: StepFunction): StepFunction => ({ file, line, endLine, name });

const keyOf = ({ file, line, endLine, name }: StepFunction): string => JSON.stringify([file, line, endLine, name]);

const stepOf = (pair: StepPair, swapped: boolean): MergedStep => ({
  weight: pair.weight,
  overlap: pair.overlap,
  shared: pair.shared,
  stepA: swapped ? pair.stepB : pair.stepA,
  stepB: swapped ? pair.stepA : pair.stepB,
});

export function mergeTwins(described: readonly TwinPair[], stepped: readonly StepPair[]): MergedTwin[] {
  const steps = new Map<string, { pair: StepPair; swapped: boolean }>();
  for (const pair of stepped) {
    steps.set(`${keyOf(pair.a)}${keyOf(pair.b)}`, { pair, swapped: false });
    steps.set(`${keyOf(pair.b)}${keyOf(pair.a)}`, { pair, swapped: true });
  }
  const used = new Set<StepPair>();
  const merged: MergedTwin[] = described.map((twin) => {
    const a = placeOf(twin.a);
    const b = placeOf(twin.b);
    const match = steps.get(`${keyOf(a)}${keyOf(b)}`);
    if (match) used.add(match.pair);
    return {
      a,
      b,
      pass: match ? "both" : "description",
      ...(twin.similarity === undefined ? {} : { similarity: twin.similarity }),
      found: twin.found,
      ...(match ? { step: stepOf(match.pair, match.swapped) } : {}),
    };
  });
  for (const pair of stepped) {
    if (used.has(pair)) continue;
    merged.push({ a: placeOf(pair.a), b: placeOf(pair.b), pass: "steps", found: [], step: stepOf(pair, false) });
  }
  const rank = (twin: MergedTwin): number => (twin.similarity === undefined ? 0 : 1);
  return merged.sort((x, y) => rank(y) - rank(x) || (x.similarity === undefined ? 0 : (y.similarity ?? 0) - x.similarity) || (y.step?.weight ?? -1) - (x.step?.weight ?? -1));
}
