const QUANTITIES = {
  "response-p50": (row) => row.response?.median,
  "response-worst": (row) => row.response?.worst,
  "longest-frame": (row) => row.longestFrame,
  "settled-p50": (row) => row.settled?.median,
  "settled-worst": (row) => row.settled?.worst,
};

export const STUTTER_MS = 50;

export const appOpenOf = (catalogue) => new Set(catalogue.filter((action) => action.perform.some((step) => step.kind === "start")).map((action) => action.name));

export function longestFramesOf(judged) {
  const frames = {};
  for (const row of judged) {
    if (row.size === "standard" && !row.news && row.notRun === undefined && Number.isFinite(row.longestFrame)) frames[row.name] = row.longestFrame;
  }
  return frames;
}

export function stutterOf({ frames, earlier, appOpen }) {
  const judged = Object.keys(frames).filter((action) => !appOpen.has(action));
  const twice = (action) => frames[action] > STUTTER_MS && earlier.findLast((run) => run.longestFrames?.[action] !== undefined)?.longestFrames[action] > STUTTER_MS;
  return { counted: judged.filter(twice), judged: judged.length };
}

function stutterReading({ reader, stutter, project, commit, committed, readAt }) {
  if (stutter === undefined || stutter.judged === 0) return [];
  return [{ project, story: reader.story, measure: reader.measure, version: reader.version, value: stutter.counted.length, unit: "actions", commit, committed, machine: "mint", runs: stutter.judged, spread: null, readAt }];
}

export function lagReadings({ readers, judged, project, commit, committed, readAt, stutter }) {
  return readers.filter((reader) => reader.recordedBy === "lag box" && reader.story !== undefined).flatMap((reader) => {
    if (reader.quantity === "stutter") return stutterReading({ reader, stutter, project, commit, committed, readAt });
    const row = judged.find((one) => one.name === reader.action && one.size === "standard" && !one.news && one.notRun === undefined);
    const value = row === undefined ? undefined : QUANTITIES[reader.quantity]?.(row);
    if (!Number.isFinite(value)) return [];
    return [{ project, story: reader.story, measure: reader.measure, version: reader.version, value, unit: "ms", commit, committed, machine: "mint", runs: row.rounds, spread: null, readAt }];
  });
}
