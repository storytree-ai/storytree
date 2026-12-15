import type { PlanUsageReading, PlanUsageWindow } from "@storytree/plan-usage";

import type { CiTimesReading } from "./reading.js";

export interface UsageGauge {
  readonly engine: PlanUsageReading["engine"];
  readonly name: string;
  readonly percent: number;
}

export interface CiTimesLines {
  readonly toMerge: string;
  readonly legs?: string;
  readonly was: string;
  readonly spark: { readonly before: string; readonly week: string };
  readonly run: string;
  readonly queue: string;
  readonly going: string;
  readonly cycles?: string;
  readonly codeReviews?: string;
  readonly testReviews?: string;
  readonly friction?: string;
  readonly gauges: readonly UsageGauge[];
  readonly detail: string;
}

const SYSTEMS: Readonly<Record<string, string>> = { linux: "Linux", win32: "Windows", darwin: "macOS" };
const BARS = "▁▂▃▄▅▆▇█";
const ENGINES = ["claude", "kimi"] as const;
const ENGINE_NAMES = { claude: "Claude", kimi: "Kimi" } as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WINDOWS: readonly PlanUsageWindow[] = ["week", "month", "five-hours"];
const WINDOW_NAMES: Readonly<Record<PlanUsageWindow, string>> = { week: "week", month: "month", "five-hours": "five hours" };
const HEADLINE: Readonly<Record<PlanUsageReading["engine"], PlanUsageWindow>> = { claude: "week", kimi: "month" };

const liveUsage = (reading: CiTimesReading) =>
  ENGINES.flatMap((engine) => WINDOWS.flatMap((window) => (reading.usage ?? []).filter((one) => one.engine === engine && one.window === window).slice(0, 1)));

const resetSaid = (one: PlanUsageReading) => {
  const at = new Date(one.resetsAt);
  if (one.window === "month") return `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  return `${WEEKDAYS[at.getDay()]} ${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
};

export function minutesSaid(minutes: number | undefined): string {
  if (minutes === undefined) return "—";
  const whole = Math.round(minutes);
  return whole < 90 ? `${whole} min` : `${Math.floor(whole / 60)} h ${String(whole % 60).padStart(2, "0")}`;
}

export function sparkline(days: readonly (number | null)[]): string {
  const known = days.filter((day): day is number => day !== null);
  const low = Math.min(...known);
  const high = Math.max(...known);
  return days.map((day) => (day === null ? "·" : BARS[high === low ? 3 : Math.round(((day - low) / (high - low)) * (BARS.length - 1))])).join("");
}

export function ago(at: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 90) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 36 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

export function ciTimesLines(reading: CiTimesReading, now = new Date()): CiTimesLines {
  const { toMerge, run, queue, legs } = reading;
  const hasLegs = legs.checks !== undefined || legs.queue !== undefined;
  const spark = sparkline(toMerge.days);
  const bound = run.bound === undefined ? "" : `, ${SYSTEMS[run.bound] ?? run.bound} slowest`;
  return {
    toMerge: minutesSaid(toMerge.median),
    ...(hasLegs ? { legs: `Checks ${minutesSaid(legs.checks)} · Queue ${minutesSaid(legs.queue)}` } : {}),
    was: toMerge.was === undefined ? "" : `${minutesSaid(toMerge.was)} last week`,
    spark: { before: spark.slice(0, 7), week: spark.slice(7) },
    run: `Run ${minutesSaid(run.median)}${bound}`,
    queue: `Queue reds ${queue.runs === 0 ? "—" : `${Math.round((queue.reds / queue.runs) * 100)}%`}`,
    ...(reading.cycles === undefined ? {} : { cycles: `${reading.cycles.runs.toFixed(1)} CI cycles, ${reading.cycles.failed.toFixed(1)} failed` }),
    ...(reading.reviews?.code === undefined ? {} : { codeReviews: `${reading.reviews.code.mean.toFixed(1)} code reviews` }),
    ...(reading.reviews?.test === undefined ? {} : { testReviews: `${reading.reviews.test.mean.toFixed(1)} test reviews` }),
    ...(reading.friction === undefined ? {} : { friction: `Friction ${reading.friction.filed} this week` }),
    gauges: liveUsage(reading).filter((one) => one.window === HEADLINE[one.engine]).map((one) => ({ engine: one.engine, name: ENGINE_NAMES[one.engine], percent: one.percent })),
    going: `In CI ${reading.now.inCi}, in queue ${reading.now.inQueue}, ${ago(reading.readAt, now)}`,
    detail: [
      `${reading.repository}, the last 7 days against the 7 before.`,
      `To merge: ready for review to merged, the median of ${toMerge.merged} pull requests this week; the bars, each day's median over two weeks, last week's dimmed.`,
      ...(hasLegs ? ["Checks and Queue: the median passing pull-request run and the median passing merge-queue run over the last 7 days; independent medians, so they do not add up to time to merge."] : []),
      ...(reading.cycles === undefined ? [] : ["CI cycles: the mean per pull request merged in the last 7 days of the CI cycles it took, one per push to the pull request and one per merge-queue entry, all its workflows together, re-runs counted, and how many of them failed."]),
      ...(reading.reviews?.code === undefined ? [] : [`Code reviews: the mean of the code slice's reviews taken (the QA ledger's) per pull request merged in the last 7 days with a code-reviewed increment, over ${reading.reviews.code.pulls} pull requests, the most ${reading.reviews.code.most}; the builder's answering turns between reviews are not counted, as the ledger does not record them.`]),
      ...(reading.reviews?.test === undefined ? [] : [`Test reviews: the mean of the test slice's reviews taken (the QA ledger's) per pull request merged in the last 7 days with a test-reviewed increment, over ${reading.reviews.test.pulls} pull requests, the most ${reading.reviews.test.most}; the test writer's answering turns between reviews are not counted, as the ledger does not record them.`]),
      ...(reading.friction === undefined ? [] : [`Friction: the friction reports filed in the last 7 days, ${reading.friction.filed}, and the recurrences added to any report in those 7 days, ${reading.friction.recurrences}.`]),
      ...liveUsage(reading).map((one) => `${ENGINE_NAMES[one.engine]} ${WINDOW_NAMES[one.window]}: ${Math.round(one.percent)}% of its limit, resets ${resetSaid(one)} · ${one.source} on ${one.machine}, ${ago(one.seenAt, now)}`),
    ].join("\n"),
  };
}

export function ciTimesText(reading: CiTimesReading, now = new Date()): string {
  const lines = ciTimesLines(reading, now);
  return [`To merge ${minutesSaid(reading.toMerge.median)} ${lines.spark.before}${lines.spark.week} ${lines.was}`.trimEnd(), lines.run, lines.queue, lines.going].join("\n");
}
