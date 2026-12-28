import type { SpendConfig } from "./config.js";

export interface SpendRow {
  invoiceMonth: string;
  day: string;
  project: string;
  service: string;
  currency: string;
  costType: string;
  cost: number;
  asOf: string;
}

export interface SpendReading {
  empty?: false;
  currency: string;
  invoiceMonth: string;
  asOf: string;
  asOfDay: string;
  monthToDate: number;
  projectedMonth: number;
  budget: number;
  overBudget: boolean;
  topServices: { service: string; cost: number; share: number }[];
  daily: { day: string; cost: number }[];
  newestCompleteDay: string;
  sevenDayMean: number;
  daySpike: boolean;
  adjustments: { costType: string; cost: number }[];
}

export const SPIKE_FLOOR = 10;

export function sydneyDay(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const daysInMonth = (day: string) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();

export function spendReading(rows: SpendRow[], now: Date, { project, budget }: SpendConfig): SpendReading | { empty: true } {
  if (rows.length === 0) return { empty: true };
  const invoiceLevel = rows.filter((r) => r.costType !== "regular");
  const usage = rows.filter((r) => r.costType === "regular");
  if (usage.length === 0) return { empty: true };
  rows = usage.filter((r) => r.project === project);
  const today = sydneyDay(now);
  const invoiceMonth = today.slice(0, 7).replace("-", "");
  const asOf = usage.reduce((max, r) => (r.asOf > max ? r.asOf : max), "");
  const asOfDay = sydneyDay(new Date(asOf));
  const newestCompleteDay = addDays(asOfDay, -1);

  const month = rows.filter((r) => r.invoiceMonth === invoiceMonth);
  const monthToDate = month.reduce((sum, r) => sum + r.cost, 0);
  const serviceSums = new Map<string, number>();
  for (const r of month) serviceSums.set(r.service, (serviceSums.get(r.service) ?? 0) + r.cost);
  const share = (cost: number) => (monthToDate === 0 ? 0 : round(cost / monthToDate, 3));
  const topServices = [...serviceSums].sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([service, cost]) => ({ service, cost: round(cost, 2), share: share(cost) }));

  const perDay = new Map<string, number>();
  for (const r of rows) perDay.set(r.day, (perDay.get(r.day) ?? 0) + r.cost);
  const costOn = (day: string) => perDay.get(day) ?? 0;
  const daily = Array.from({ length: 8 }, (_, i) => addDays(newestCompleteDay, i - 7)).map((day) => ({ day, cost: round(costOn(day), 2) }));

  const recentRate = [0, 1, 2].reduce((sum, i) => sum + costOn(addDays(newestCompleteDay, -i)), 0) / 3;
  const daysLeft = asOfDay.slice(0, 7) === today.slice(0, 7) ? daysInMonth(asOfDay) - Number(asOfDay.slice(8)) : daysInMonth(today);
  const projectedMonth = monthToDate + recentRate * daysLeft;

  const sevenDayMean = Array.from({ length: 7 }, (_, i) => costOn(addDays(newestCompleteDay, -1 - i))).reduce((a, b) => a + b, 0) / 7;
  const newest = costOn(newestCompleteDay);

  return {
    currency: usage[0]?.currency ?? "",
    invoiceMonth,
    asOf,
    asOfDay,
    monthToDate: round(monthToDate, 2),
    projectedMonth: round(projectedMonth, 2),
    budget,
    overBudget: projectedMonth > budget,
    topServices,
    daily,
    newestCompleteDay,
    sevenDayMean: round(sevenDayMean, 2),
    daySpike: newest > 2 * sevenDayMean && newest > SPIKE_FLOOR,
    adjustments: invoiceLevel.filter((r) => r.invoiceMonth === invoiceMonth).map((r) => ({ costType: r.costType, cost: round(r.cost, 2) })),
  };
}

export function rowsFromResponse(reply: { jobComplete?: boolean; rows?: { f: { v: string | null }[] }[] }): SpendRow[] {
  if (!reply.jobComplete) throw new Error("the billing export query did not finish in time");
  return (reply.rows ?? []).map(({ f }) => {
    const v = (i: number) => f[i]?.v ?? "";
    return { invoiceMonth: v(0), day: v(1), project: v(2), service: v(3), currency: v(4), costType: v(5), cost: Number(v(6)), asOf: v(7) };
  });
}
