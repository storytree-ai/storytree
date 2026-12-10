import type { Storytree } from "@storytree/library";
import { verb, VerbRefusal, type VerbFamily } from "@storytree/library/verbs";

import { liveReadings, planUsageStore, type PlanUsageReading, type PlanUsageWindow } from "../store.js";

const NO_TOOL = { absent: "the plan usage is read at the command line, where a spoken answer is asked for" };
const ENGINES = [["claude", "Claude"], ["kimi", "Kimi"]] as const;
const WINDOW_ORDER: readonly PlanUsageWindow[] = ["week", "month", "five-hours"];
const WINDOW_NAMES: Readonly<Record<PlanUsageWindow, string>> = { week: "week", month: "month", "five-hours": "five hours" };
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function ago(at: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(at)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 90) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 36 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function resetSaid(one: PlanUsageReading): string {
  const at = new Date(one.resetsAt);
  if (one.window === "month") return `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  return `${WEEKDAYS[at.getDay()]} ${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}`;
}

function lineOf(name: string, readings: readonly PlanUsageReading[], now: Date): string {
  if (readings.length === 0) return `${name}: no reading`;
  const windows = readings.map((one) => `${WINDOW_NAMES[one.window]} ${Math.round(one.percent)}%, resets ${resetSaid(one)}`).join("; ");
  const seen = readings.reduce((latest, one) => (one.seenAt > latest ? one.seenAt : latest), "");
  return `${name}: ${windows}, read ${ago(seen, now)}`;
}

const usage = verb({
  command: { family: "usage", name: "usage", summary: "how much of each engine's plan is used: Claude's week and Kimi's month and five hours, each with its reset and how long ago it was read", usage: "usage" },
  tool: NO_TOOL,
  inputs: {},
  async act(_inputs, context) {
    if (context.server === undefined) throw new VerbRefusal("the plan usage is kept in the library server's own database, which this door has not opened");
    const now = new Date();
    const live = await liveReadings(await planUsageStore(context.server as Storytree), now);
    const text = ENGINES.map(([engine, name]) =>
      lineOf(name, live.filter((one) => one.engine === engine).sort((a, b) => WINDOW_ORDER.indexOf(a.window) - WINDOW_ORDER.indexOf(b.window)), now),
    ).join("\n");
    return { text, data: { readings: live } };
  },
});

export const USAGE_FAMILIES: readonly VerbFamily[] = [
  { name: "usage", summary: "how much of each engine's plan is used, spoken in one line per engine", order: 24.4, bare: usage, verbs: [] },
];
