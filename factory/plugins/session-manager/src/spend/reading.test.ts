import assert from "node:assert/strict";
import { test } from "node:test";
import { rowsFromResponse, spendReading, type SpendReading, type SpendRow } from "./reading.js";

const now = new Date("2026-10-29T22:15:00.000Z");
const CONFIG = { project: "demo-project-1", billingTable: "gcp_billing_export_v1_000000_000000_000000", budget: 40 };
const OTHER = "other-project-2";

function read(rows: SpendRow[], at = now): SpendReading {
  const reading = spendReading(rows, at, CONFIG);
  assert.ok(!("empty" in reading && reading.empty), "the reading is empty");
  return reading as SpendReading;
}

function flatMonth(overrides: Record<string, number> = {}, project = CONFIG.project): SpendRow[] {
  const rows: SpendRow[] = [];
  for (let d = 1; d <= 30; d++) {
    const day = `2026-10-${String(d).padStart(2, "0")}`;
    rows.push({ invoiceMonth: "202610", day, project, service: "Cloud Storage", currency: "AUD", costType: "regular", cost: overrides[day] ?? 1, asOf: d === 30 ? "2026-10-29T19:00:00Z" : `${day}T12:00:00Z` });
  }
  return rows;
}

test("3.1 · the month is projected from the last 3 complete days, not the month's average", () => {
  const reading = read(flatMonth({ "2026-10-27": 4, "2026-10-28": 4, "2026-10-29": 4 }), now);
  assert.equal(reading.asOfDay, "2026-10-30");
  assert.equal(reading.monthToDate, 39);
  assert.equal(reading.projectedMonth, 43);
  assert.equal(reading.overBudget, true);
});

test("3.2 · a spike is the newest complete day over 2x the mean of the 7 days before it and over AUD 10", () => {
  const spike = read(flatMonth({ "2026-10-29": 11, "2026-10-30": 50 }), now);
  assert.equal(spike.newestCompleteDay, "2026-10-29");
  assert.equal(spike.sevenDayMean, 1);
  assert.equal(spike.daySpike, true);

  assert.equal(read(flatMonth({ "2026-10-29": 9 }), now).daySpike, false);
  const busy: Record<string, number> = {};
  for (let d = 22; d <= 28; d++) busy[`2026-10-${d}`] = 8;
  assert.equal(read(flatMonth({ ...busy, "2026-10-29": 12 }), now).daySpike, false);
});

test("3.3 · the reading names the top 3 services with their shares and the daily costs, counting the configured project only", () => {
  const usage = (service: string, cost: number, project = CONFIG.project): SpendRow => ({ invoiceMonth: "202610", day: "2026-10-20", project, service, currency: "AUD", costType: "regular", cost, asOf: "2026-10-20T12:00:00Z" });
  const rows = [usage("Networking", 0.5), usage("Logging", 0.2), ...flatMonth(), usage("BigQuery", 10, OTHER), usage("Cloud Run", 5)];
  const reading = read(rows, now);
  assert.equal(reading.monthToDate, 35.7);
  assert.deepEqual(reading.topServices.map((s) => [s.service, s.cost, s.share]), [["Cloud Storage", 30, 0.84], ["Cloud Run", 5, 0.14], ["Networking", 0.5, 0.014]]);
  assert.equal("storytreeShare" in reading, false);
  assert.equal(reading.daily.length, 8);
  assert.deepEqual(reading.daily.at(-1), { day: "2026-10-29", cost: 1 });
  assert.equal(reading.currency, "AUD");
});

test("3.4 · last month's rows count toward the daily costs, never toward month-to-date", () => {
  const rows: SpendRow[] = ["2026-10-01", "2026-10-02", "2026-10-03"].map((day) => ({ invoiceMonth: "202610", day, project: CONFIG.project, service: "Cloud Storage", currency: "AUD", costType: "regular", cost: 0, asOf: day === "2026-10-03" ? "2026-10-02T19:00:00Z" : `${day}T12:00:00Z` }));
  for (const day of ["2026-09-26", "2026-09-27", "2026-09-28", "2026-09-29", "2026-09-30"]) rows.push({ invoiceMonth: "202609", day, project: CONFIG.project, service: "Cloud Storage", currency: "AUD", costType: "regular", cost: 7, asOf: `${day}T12:00:00Z` });
  const early = read(rows, new Date("2026-10-02T22:15:00.000Z"));
  assert.equal(early.monthToDate, 0);
  assert.equal(early.newestCompleteDay, "2026-10-02");
  assert.equal(early.sevenDayMean, 5);
});

test("3.5 · an empty export reads as empty, with nothing projected", () => {
  assert.deepEqual(spendReading([], now, CONFIG), { empty: true });
});

test("3.6 · BigQuery's query reply becomes rows, its numbers read as numbers", () => {
  const reply = {
    jobComplete: true,
    rows: [{ f: [{ v: "202610" }, { v: "2026-10-29" }, { v: "demo-project-1" }, { v: "Cloud Storage" }, { v: "AUD" }, { v: "regular" }, { v: "1.25" }, { v: "2026-10-29T19:00:00Z" }] }],
  };
  assert.deepEqual(rowsFromResponse(reply), [{ invoiceMonth: "202610", day: "2026-10-29", project: "demo-project-1", service: "Cloud Storage", currency: "AUD", costType: "regular", cost: 1.25, asOf: "2026-10-29T19:00:00Z" }]);
  assert.throws(() => rowsFromResponse({ jobComplete: false }), /did not finish/);
});

test("3.7 · an invoice adjustment or tax (a goodwill credit, say) is listed apart, never in month-to-date, the projection or a spike", () => {
  const rows = flatMonth();
  rows.push({ invoiceMonth: "202610", day: "2026-10-01", project: "(no project)", service: "Invoice", currency: "AUD", costType: "adjustment", cost: -500, asOf: "2026-10-01T08:00:00Z" });
  rows.push({ invoiceMonth: "202610", day: "2026-10-01", project: CONFIG.project, service: "Invoice", currency: "AUD", costType: "tax", cost: -50, asOf: "2026-10-01T08:00:00Z" });
  const reading = read(rows, now);
  assert.equal(reading.monthToDate, 30);
  assert.equal(reading.projectedMonth, 31);
  assert.deepEqual(reading.adjustments, [{ costType: "adjustment", cost: -500 }, { costType: "tax", cost: -50 }]);
  assert.equal(reading.topServices[0]?.share, 1);
  assert.deepEqual(reading.daily[0], { day: "2026-10-22", cost: 1 });

  const inWindow = flatMonth();
  inWindow.push({ invoiceMonth: "202610", day: "2026-10-25", project: CONFIG.project, service: "Invoice", currency: "AUD", costType: "adjustment", cost: -500, asOf: "2026-10-25T08:00:00Z" });
  inWindow.push({ invoiceMonth: "202610", day: "2026-10-29", project: CONFIG.project, service: "Invoice", currency: "AUD", costType: "tax", cost: 50, asOf: "2026-10-29T08:00:00Z" });
  const around = read(inWindow, now);
  assert.equal(around.sevenDayMean, 1);
  assert.equal(around.daySpike, false);
});

function otherRow(day: string, cost: number, asOf = `${day}T12:00:00Z`): SpendRow {
  return { invoiceMonth: "202610", day, project: OTHER, service: "BigQuery", currency: "AUD", costType: "regular", cost, asOf };
}

test("3.14 · another project's usage changes none of the figures: month-to-date, projection, services, daily, mean, spike, budget", () => {
  const half: Record<string, number> = {};
  for (let d = 1; d <= 30; d++) half[`2026-10-${String(d).padStart(2, "0")}`] = 0.5;
  const alone = read(flatMonth(half), now);
  assert.equal(alone.overBudget, false);
  assert.equal(alone.daySpike, false);

  const rows = flatMonth(half);
  for (let d = 1; d <= 28; d++) rows.push(otherRow(`2026-10-${String(d).padStart(2, "0")}`, 5));
  rows.push(otherRow("2026-10-29", 60, "2026-10-29T18:00:00Z"));
  const withOther = read(rows, now);

  assert.deepEqual(withOther, alone);
  assert.equal(withOther.overBudget, false);
  assert.equal(withOther.daySpike, false);
});

test("3.15 · a month with usage rows of another project only reads as zero spend, not as an empty export", () => {
  const reading = read([otherRow("2026-10-28", 8), otherRow("2026-10-29", 9, "2026-10-29T18:00:00Z")], now);
  assert.equal(reading.monthToDate, 0);
  assert.equal(reading.projectedMonth, 0);
  assert.equal(reading.overBudget, false);
  assert.equal(reading.daySpike, false);
  assert.deepEqual(reading.topServices, []);
});

test("3.16 · the export's freshness comes from every project's rows: a quiet day of the configured project reads as cost 0, not as an older day", () => {
  const rows = flatMonth().filter((r) => r.day <= "2026-10-27");
  rows.push(otherRow("2026-10-28", 3), otherRow("2026-10-29", 3), otherRow("2026-10-30", 3, "2026-10-29T19:00:00Z"));
  const reading = read(rows, now);
  assert.equal(reading.asOf, "2026-10-29T19:00:00Z");
  assert.equal(reading.asOfDay, "2026-10-30");
  assert.equal(reading.newestCompleteDay, "2026-10-29");
  assert.deepEqual(reading.daily.slice(-2), [{ day: "2026-10-28", cost: 0 }, { day: "2026-10-29", cost: 0 }]);
});

test("3.22 · the reading counts the configured project's usage only, gives the configured budget, and is over it only when the projection is higher", () => {
  const rows = [...flatMonth({}, OTHER), ...flatMonth(Object.fromEntries(flatMonth().map((r) => [r.day, 9])))];
  const judged = (project: string, budget: number) => {
    const reading = spendReading(rows, now, { ...CONFIG, project, budget }) as SpendReading;
    return [reading.monthToDate, reading.projectedMonth, reading.budget, reading.overBudget];
  };
  assert.deepEqual(judged(OTHER, 30.99), [30, 31, 30.99, true]);
  assert.deepEqual(judged(OTHER, 31), [30, 31, 31, false]);
  assert.deepEqual(judged(CONFIG.project, 278), [270, 279, 278, true]);
  assert.deepEqual(judged(CONFIG.project, 500), [270, 279, 500, false]);
});
