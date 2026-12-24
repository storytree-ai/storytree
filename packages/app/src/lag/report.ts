import { DEFAULT_BUDGET, type Budget, type LagAction } from "@storytree/map-renderer/actions";

import { FREEZE_MS } from "./freeze.js";
import type { KeptReading } from "./readings.js";
import { opensTheApp } from "./start.js";

const WINDOW_DAYS = 7;
const ENOUGH = 10;
const UNRESPONSIVE = "unresponsive window";

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

type Row = { name: string; readings: KeptReading[]; budget: Budget | undefined; start: boolean; over: string[]; score: number };

function row(name: string, readings: KeptReading[], budget: Budget | undefined, start: boolean): Row {
  if (budget === undefined) return { name, readings, budget, start, over: [], score: -1 };
  const settledMiss = Math.max(0, ...readings.filter((r) => start || !r.progress).map((r) => r.settled));
  const ratios = {
    ...(start ? {} : {
      response: Math.max(...readings.map((r) => r.response)) / budget.responseMs,
      frame: Math.max(...readings.map((r) => r.longestFrame)) / budget.frameMs,
    }),
    settled: settledMiss / budget.settledMs,
  };
  return { name, readings, budget, start, over: Object.entries(ratios).filter(([, ratio]) => ratio > 1).map(([what]) => what), score: Math.max(...Object.values(ratios)) };
}

function spread(values: number[], under?: number): string {
  const ms = (n: number) => (under !== undefined && n < under ? `<${under}` : n.toFixed(0));
  return `${ms(percentile(values, 0.5))} / ${ms(percentile(values, 0.75))} / ${ms(Math.max(...values))}`;
}

function columns(lines: string[][]): string[] {
  const widths = lines[0]!.map((_, column) => Math.max(...lines.map((line) => line[column]!.length)));
  return lines.map((line) => line.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd());
}

function freezeSection(readings: readonly KeptReading[]): string[] {
  const lengths = new Map<string, number[]>();
  for (const { freeze, longestFrame } of readings) {
    if (freeze === undefined) continue;
    const where = freeze.side === "page" ? `page ${freeze.surface}` : freeze.kind === "stall" ? "main process stall" : UNRESPONSIVE;
    lengths.set(where, [...(lengths.get(where) ?? []), longestFrame]);
  }
  if (lengths.size === 0) return [];
  const worst = ([where, of]: [string, number[]]) => (where === UNRESPONSIVE ? Number.MAX_VALUE : Math.max(...of));
  const rows = [...lengths].sort((a, b) => worst(b) - worst(a)).map(([where, of]) => [where, String(of.length),
    ...(where === UNRESPONSIVE ? ["-", "-"] : [percentile(of, 0.5).toFixed(0), Math.max(...of).toFixed(0)])]);
  return [
    `Freezes of ${FREEZE_MS} ms or more, the last ${WINDOW_DAYS} days, against the ${DEFAULT_BUDGET.frameMs} ms frame budget (in ms).`,
    ...columns([["where", "freezes", "median", "worst"], ...rows]),
  ];
}

export function lagReport(readings: readonly KeptReading[], options: { now: number; catalogue: readonly LagAction[]; file: string }): string {
  const since = options.now - WINDOW_DAYS * 86_400_000;
  const recent = readings.filter((r) => Date.parse(r.at) >= since);
  if (recent.length === 0) return `No lag readings in the last ${WINDOW_DAYS} days in ${options.file}. The desktop app records them as you use it.`;
  const actions = recent.filter((r) => r.freeze === undefined);
  if (actions.length === 0) return freezeSection(recent).join("\n");
  const budgets = new Map<string, Budget>();
  const starts = new Set<string>();
  for (const action of options.catalogue) if (action.field !== undefined && !budgets.has(action.field)) {
    if (opensTheApp(action)) starts.add(action.field);
    budgets.set(action.field, opensTheApp(action) ? { ...action.budget, settledMs: action.limitMs } : action.budget);
  }
  const names = [...new Set(actions.map((r) => r.name))];
  const rows = names.map((name) => row(name, actions.filter((r) => r.name === name), budgets.get(name), starts.has(name))).sort((a, b) => b.score - a.score);
  const table = [["action", "readings", "response p50/p75/worst", "longest frame p50/p75/worst", "settled p50/p75/worst", "budget", "over budget"],
    ...rows.map(({ name, readings: rs, budget, start, over }) => [name, String(rs.length), start ? "-" : spread(rs.map((r) => r.response), 16), start ? "-" : spread(rs.map((r) => r.longestFrame), 50),
      spread(rs.map((r) => r.settled)), budget === undefined ? "none in this version's catalogue" : `${start ? "- / -" : `${budget.responseMs} / ${budget.frameMs}`} / ${budget.settledMs}`,
      over.length === 0 ? "-" : over.join(", ")])];
  const turns = rows.map(({ name, readings: rs }) => ({ name, frames: rs.flatMap((r) => (r.frames === undefined ? [] : [r.frames])) })).filter((turn) => turn.frames.length > 0)
    .map(({ name, frames }) => `${name} frames: p50 ${percentile(frames.map((f) => f.p50), 0.5)} ms, p95 ${percentile(frames.map((f) => f.p95), 0.5)} ms (medians over ${frames.length} turns), `
      + `longest ${Math.max(...frames.map((f) => f.max))} ms, ${frames.reduce((sum, f) => sum + f.over, 0)} over 50 ms`);
  const stages = rows.flatMap(({ name, readings: rs }) => [true, false].flatMap((kept) => {
    const of = rs.flatMap((r) => (r.start?.kept === kept ? [{ ...r.start, settled: r.settled }] : []));
    if (of.length === 0) return [];
    const each = ([["app ready", "appReady"], ["library open", "libraryOpen"], ["window ready", "windowReady"], ["settled", "settled"]] as const)
      .map(([label, key]) => `${label} ${spread(of.map((one) => one[key]))}`);
    return `${name} ${kept ? "kept" : "fresh"}: ${each.join(", ")} (p50 / p75 / worst ms from launch, ${of.length} ${of.length === 1 ? "start" : "starts"})`;
  }));
  const few = rows.filter((r) => r.readings.length < ENOUGH).map((r) => `${r.name} has fewer than ${ENOUGH} readings: too few to judge.`);
  return [
    `Lag in real use, the last ${WINDOW_DAYS} days, against each action's budget (response / longest frame / settled, in ms; settled may run longer while progress is on show).`,
    ...columns(table),
    ...turns,
    ...stages,
    ...few,
    ...freezeSection(recent),
  ].join("\n");
}
