import type { BackOff, LaneRow, LaneWindow, Prediction, Touched } from "./lanes.js";

export const MEASURES: readonly { readonly name: string; readonly means: string }[] = [
  { name: "tokens", means: "every own request's input, cache and output tokens, its subagents' included, of the agent sessions that claimed the increment or a capability under it, a session that drove several increments counting each request toward the one it had claimed most recently (9.18's count); claim back-offs are excluded and reported separately" },
  { name: "dollars", means: "those tokens at Anthropic's list price for the model that answered each request (cache writes at 1.25 times input for five minutes, twice for an hour)" },
  { name: "review rounds", means: "the change-reviewer's reviews the QA ledger recorded as taken for the increment" },
  { name: "landed", means: "the share of lanes whose increment closed landed, rather than failed or withdrawn" },
  { name: "fix sessions", means: "fix sessions the watcher started on the increment's pull request going red, repeated lines with the same fix key counting once and backed-off fix sessions excluded" },
  { name: "review sessions", means: "review sessions the watcher started on the increment's pull requests going red" },
  { name: "fix sessions per red", means: "fix sessions divided by distinct reds, a red being one pull request at one head and each legacy line without a head its own red, with fix and review lines included; unattributed when the increment has no red" },
  { name: "fix sessions per pull request", means: "fix sessions divided by the distinct pull requests with reds on the increment, fix and review lines included; unattributed when the increment has no red" },
  { name: "queue reds", means: "times the merge queue removed the increment's pull request for failed checks" },
];

function quantile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (at - low);
}

export interface Spread {
  readonly lanes: number;
  readonly of: number;
  readonly median?: number;
  readonly quartiles?: readonly [number, number];
  readonly range?: readonly [number, number];
}

export function spreadOf(values: readonly (number | undefined)[]): Spread {
  const found = values.filter((value): value is number => value !== undefined).sort((a, b) => a - b);
  if (found.length === 0) return { lanes: 0, of: values.length };
  return { lanes: found.length, of: values.length, median: quantile(found, 0.5), quartiles: [quantile(found, 0.25), quantile(found, 0.75)], range: [found[0]!, found[found.length - 1]!] };
}

export interface GroupMeasures {
  readonly id: string;
  readonly title: string;
  readonly lanes: number;
  readonly landed: number;
  readonly tokens: Spread;
  readonly dollars: Spread;
  readonly rounds: Spread;
  readonly fixSessions: Spread;
  readonly reviewSessions: Spread;
  readonly fixSessionsPerRed: Spread;
  readonly fixSessionsPerPullRequest: Spread;
  readonly queueReds: Spread;
}

export function groupMeasures(rows: readonly LaneRow[], of: (row: LaneRow) => readonly Touched[]): GroupMeasures[] {
  const groups = new Map<string, { title: string; rows: LaneRow[] }>();
  for (const row of rows) {
    for (const one of of(row)) {
      const group = groups.get(one.id) ?? { title: one.title, rows: [] };
      group.rows.push(row);
      groups.set(one.id, group);
    }
  }
  return [...groups].map(([id, { title, rows: mine }]) => ({
    id, title, lanes: mine.length,
    landed: mine.filter((row) => row.disposition === "landed").length,
    tokens: spreadOf(mine.map((row) => row.tokens)),
    dollars: spreadOf(mine.map((row) => row.dollars)),
    rounds: spreadOf(mine.map((row) => row.rounds)),
    fixSessions: spreadOf(mine.map((row) => row.fixSessions)),
    reviewSessions: spreadOf(mine.map((row) => row.reviewSessions)),
    fixSessionsPerRed: spreadOf(mine.map((row) => row.fixSessionsPerRed)),
    fixSessionsPerPullRequest: spreadOf(mine.map((row) => row.fixSessionsPerPullRequest)),
    queueReds: spreadOf(mine.map((row) => row.queueReds)),
  })).sort((a, b) => b.lanes - a.lanes || a.title.localeCompare(b.title));
}

export interface BackOffGroup {
  readonly contested: BackOff["contested"];
  readonly count: number;
  readonly holders: readonly string[];
  readonly yieldingIncrements: readonly string[];
  readonly yieldingSessions: readonly string[];
  readonly backOffs: readonly BackOff[];
}

export function groupBackOffs(rows: readonly LaneRow[]): BackOffGroup[] {
  const groups = new Map<string, { contested: BackOff["contested"]; backOffs: BackOff[] }>();
  for (const row of rows) {
    for (const backOff of row.backOffs ?? []) {
      const key = JSON.stringify([backOff.contested.kind, backOff.contested.id]);
      const group = groups.get(key) ?? { contested: backOff.contested, backOffs: [] };
      group.backOffs.push(backOff);
      groups.set(key, group);
    }
  }
  return [...groups.values()].map(({ contested, backOffs }) => ({
    contested,
    count: backOffs.length,
    holders: [...new Set(backOffs.map((one) => one.holder))].sort(),
    yieldingIncrements: [...new Set(backOffs.map((one) => one.yieldingIncrement))].sort(),
    yieldingSessions: [...new Set(backOffs.map((one) => one.yieldingSession))].sort(),
    backOffs,
  })).sort((a, b) => b.count - a.count || a.contested.title.localeCompare(b.contested.title) || a.contested.id.localeCompare(b.contested.id));
}

export interface PredictionSummary {
  readonly increments: number;
  readonly listed: number;
  readonly noneNeeded: number;
  readonly unchecked: number;
  readonly predicted: number;
  readonly claimed: number;
  readonly predictedClaimed: number;
  readonly foundMidWork: number;
  readonly touched: number;
  readonly touchedPredicted: number;
  readonly touchedClaimed: number;
  readonly storyOnlyFiles: number;
  readonly unownedFiles: number;
  readonly judged: number;
  readonly held: number;
}

export function predictionSummary(rows: readonly LaneRow[]): PredictionSummary {
  const readings = rows.flatMap((row) => (row.prediction === undefined ? [] : [row.prediction]));
  const checked = readings.filter((reading) => reading.kind !== "unchecked");
  const sum = (of: (reading: Prediction) => number | undefined): number => checked.reduce((total, reading) => total + (of(reading) ?? 0), 0);
  return {
    increments: readings.length,
    listed: readings.filter((reading) => reading.kind === "listed").length,
    noneNeeded: readings.filter((reading) => reading.kind === "none-needed").length,
    unchecked: readings.length - checked.length,
    predicted: sum((reading) => reading.predicted.length),
    claimed: sum((reading) => reading.claimed.length),
    predictedClaimed: sum((reading) => reading.predictedClaimed),
    foundMidWork: sum((reading) => reading.foundMidWork),
    touched: sum((reading) => reading.touched?.length),
    touchedPredicted: sum((reading) => reading.touchedPredicted),
    touchedClaimed: sum((reading) => reading.touchedClaimed),
    storyOnlyFiles: sum((reading) => reading.storyOnlyFiles),
    unownedFiles: sum((reading) => reading.unownedFiles),
    judged: checked.filter((reading) => reading.held !== undefined).length,
    held: checked.filter((reading) => reading.held === true).length,
  };
}

function predictionLines(sums: PredictionSummary): string[] {
  const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;
  return [
    "Capability prediction (the capabilities list as it stood before the first agent claim, against the capabilities agents claimed and those owning the files the merged pull request changed; report only):",
    `  ${plural(sums.increments, "increment")} read: ${sums.listed} listed, ${sums.noneNeeded} none-needed, ${sums.unchecked} unchecked (an empty list with no none-needed reason, left out of every count below).`,
    `  ${sums.predictedClaimed} of ${sums.predicted} predicted were claimed; ${sums.predictedClaimed} of ${sums.claimed} claimed were predicted; ${sums.foundMidWork} found mid-work (claimed capabilities the prediction did not name).`,
    `  ${sums.touchedPredicted} of ${sums.touched} touched were predicted; ${sums.touchedClaimed} of ${sums.touched} touched were claimed (counted where the changed files were found).`,
    `  ${sums.held} of ${sums.judged} predictions held (every touched capability was predicted; a none-needed one holds when none was touched).`,
    `  Changed files outside the touched set: ${plural(sums.storyOnlyFiles, "story-only file")} (a story's package, no capability), ${plural(sums.unownedFiles, "unowned file")} (no story).`,
  ];
}

function share(rows: readonly LaneRow[], measure: keyof LaneRow["unattributed"]): string {
  const found = rows.filter((row) => row.unattributed[measure] === undefined).length;
  return `${found} of ${rows.length} (${Math.round((100 * found) / rows.length)}%)`;
}

const number = (value: number, unit: string): string => unit === "$" ? `$${value.toFixed(2)}` : unit === "tokens" ? `${Math.round(value).toLocaleString("en")}` : `${Math.round(value * 10) / 10}`;

function backOffSpend(backOff: BackOff): string {
  const found = [
    ...(backOff.tokens === undefined ? [] : [`${number(backOff.tokens, "tokens")} tokens`]),
    ...(backOff.dollars === undefined ? [] : [number(backOff.dollars, "$")]),
  ];
  const missing = (["tokens", "dollars"] as const).flatMap((measure) => backOff.unattributed[measure] === undefined ? [] : [`${measure} not attributed: ${backOff.unattributed[measure]}`]);
  return [...(found.length === 0 ? [] : [found.join(", ")]), ...missing].join("; ");
}

function backOffGroupLines(group: BackOffGroup): string[] {
  return [
    `  ${group.contested.title} [${group.contested.id}] (${group.contested.kind}): ${group.count} back-off${group.count === 1 ? "" : "s"}; holders ${group.holders.join(", ")}; yielding increments ${group.yieldingIncrements.join(", ")}; yielding sessions ${group.yieldingSessions.join(", ")}`,
    ...group.backOffs.map((one) => `    ${one.yieldingSession} (${one.yieldingIncrement}) yielded to ${one.holder}: ${backOffSpend(one)}`),
  ];
}

function spreadLine(name: string, spread: Spread, unit: string): string {
  if (spread.median === undefined) return `    ${name}: not attributed for any of ${spread.of} lanes`;
  const say = (value: number): string => number(value, unit);
  return `    ${name}: median ${say(spread.median)}, middle half ${say(spread.quartiles![0])}–${say(spread.quartiles![1])}, range ${say(spread.range![0])}–${say(spread.range![1])} (${spread.lanes} of ${spread.of} lanes)`;
}

function groupLines(group: GroupMeasures): string[] {
  return [
    `  ${group.title} [${group.id}]: ${group.lanes} lane${group.lanes === 1 ? "" : "s"}, ${group.landed} landed (${Math.round((100 * group.landed) / group.lanes)}%)`,
    spreadLine("tokens", group.tokens, "tokens"),
    spreadLine("dollars", group.dollars, "$"),
    spreadLine("review rounds", group.rounds, ""),
    spreadLine("fix sessions", group.fixSessions, ""),
    spreadLine("review sessions", group.reviewSessions, ""),
    spreadLine("fix sessions per red", group.fixSessionsPerRed, ""),
    spreadLine("fix sessions per pull request", group.fixSessionsPerPullRequest, ""),
    spreadLine("queue reds", group.queueReds, ""),
  ];
}

export function measuresText(rows: readonly LaneRow[], window: LaneWindow): string {
  const head = `Lane measures for increments closed ${window.from} to ${window.to} (report only: nothing gates on these, and none is a verdict).`;
  if (rows.length === 0) return `${head}\nNo increment closed in that window.`;
  const lines = [
    head,
    `${rows.length} increment${rows.length === 1 ? "" : "s"} closed. Attributed: tokens ${share(rows, "tokens")}, dollars ${share(rows, "dollars")}, review rounds ${share(rows, "rounds")}, changed files ${share(rows, "files")}. A measure not attributed is left out of its median, never counted as zero.`,
    "Each measure is per lane:",
    ...MEASURES.map((measure) => `  ${measure.name}: ${measure.means}.`),
    "",
    "Per story (by the increment's capabilities list and the files its pull request changed):",
    ...groupMeasures(rows, (row) => row.stories).flatMap(groupLines),
    "",
    "Per capability:",
    ...groupMeasures(rows, (row) => row.capabilities).flatMap(groupLines),
  ];
  const backOffs = groupBackOffs(rows);
  if (backOffs.length > 0) lines.push("", "Claim back-offs by contested part (report only):", ...backOffs.flatMap(backOffGroupLines));
  if (rows.some((row) => row.prediction !== undefined)) lines.push("", ...predictionLines(predictionSummary(rows)));
  const missing = rows.filter((row) => Object.keys(row.unattributed).length > 0);
  if (missing.length > 0) {
    lines.push("", "Not attributed:");
    for (const row of missing) lines.push(`  ${row.increment} (${row.title}): ${Object.entries(row.unattributed).map(([measure, why]) => `${measure}: ${why}`).join("; ")}`);
  }
  const caveated = rows.filter((row) => Object.keys(row.caveats).length > 0);
  if (caveated.length > 0) {
    lines.push("", "Counted with a caveat:");
    for (const row of caveated) lines.push(`  ${row.increment} (${row.title}): ${Object.entries(row.caveats).map(([measure, why]) => `${measure}: ${why}`).join("; ")}`);
  }
  return lines.join("\n");
}
