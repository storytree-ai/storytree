import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { gcloudToken, readSpendRows, spendQuery, spendReport } from "./bigquery.js";

const now = new Date("2026-10-29T22:15:00.000Z");
const CONFIG = { project: "demo-project-1", billingTable: "gcp_billing_export_v1_000000_000000_000000", budget: 40 };
const OTHER = { project: "other-project-2", billingTable: "gcp_billing_export_v1_111111_111111_111111", budget: 12 };

function fakeFetch(tables: string[]) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(url), method: init?.method ?? "GET", body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const json = String(url).endsWith("/tables")
      ? { tables: tables.map((tableId) => ({ tableReference: { tableId } })) }
      : { jobComplete: true, rows: [{ f: ["202610", "2026-10-29", "demo-project-1", "Cloud Storage", "AUD", "regular", "1.5", "2026-10-29T19:00:00Z"].map((v) => ({ v })) }] };
    return new Response(JSON.stringify(json), { status: 200 });
  };
  return { fetch: fetch as typeof globalThis.fetch, sent };
}

test("3.8 · an export with no standard table reads as null, and no query is sent", async () => {
  const { fetch, sent } = fakeFetch(["some_other_table"]);
  assert.equal(await readSpendRows(now, CONFIG, { fetch, token: () => "t" }), null);
  assert.deepEqual(sent.map((s) => s.method), ["GET"]);
});

test("3.9 · the table listing is a plain GET, and the one query is a POST of standard SQL in the export's region", async () => {
  const { fetch, sent } = fakeFetch([CONFIG.billingTable]);
  const rows = await readSpendRows(now, CONFIG, { fetch, token: () => "t" });
  assert.equal(rows?.[0]?.cost, 1.5);
  assert.equal(sent.length, 2);
  assert.deepEqual([sent[0]?.method, sent[0]?.body], ["GET", undefined]);
  assert.equal(sent[1]?.method, "POST");
  assert.match(String(sent[1]?.url), /\/queries$/);
  assert.deepEqual([(sent[1]?.body as { useLegacySql: boolean }).useLegacySql, (sent[1]?.body as { location: string }).location], [false, "australia-southeast1"]);
});

test("3.10 · the command's report is the empty reason for a missing export, and the reading for rows", () => {
  assert.deepEqual(spendReport(null, now, CONFIG), { empty: true, reason: "billing export: no tables yet" });
  const report = spendReport([{ invoiceMonth: "202610", day: "2026-10-29", project: "demo-project-1", service: "Cloud Storage", currency: "AUD", costType: "regular", cost: 2, asOf: "2026-10-29T19:00:00Z" }], now, CONFIG);
  assert.equal("monthToDate" in report && report.monthToDate, 2);
  assert.equal("budget" in report && report.budget, 40);
});

function fakeMachine(files: Record<string, string>, env: Record<string, string> = {}) {
  const ran: { command: string; args: string[] }[] = [];
  const machine = {
    env,
    home: "/home/m",
    exists: (file: string) => file in files,
    readFile: (file: string) => files[file] ?? "",
    run: (command: string, args: string[]) => { ran.push({ command, args }); return "the-token\n"; },
  };
  return { machine, ran };
}

test("3.11 · on the Mint box the token comes from the SDK's own gcloud, signed in with the box's service-account key", () => {
  const key = path.join("/home/m", ".config", "gcloud", "application_default_credentials.json");
  const sdkCopy = path.join("/home/m", "google-cloud-sdk", "bin", "gcloud");
  const { machine, ran } = fakeMachine({ [sdkCopy]: "", [key]: JSON.stringify({ type: "service_account" }) });
  assert.equal(gcloudToken(machine), "the-token");
  assert.deepEqual(ran, [{ command: sdkCopy, args: ["auth", "print-access-token", `--credential-file-override=${key}`] }]);
});

test("3.12 · a key named by GOOGLE_APPLICATION_CREDENTIALS is the one used", () => {
  const { machine, ran } = fakeMachine({ "/keys/box.json": JSON.stringify({ type: "service_account" }) }, { GOOGLE_APPLICATION_CREDENTIALS: "/keys/box.json" });
  gcloudToken(machine);
  assert.deepEqual(ran, [{ command: "gcloud", args: ["auth", "print-access-token", "--credential-file-override=/keys/box.json"] }]);
});

test("3.13 · with no service-account key (none, a person's sign-in, or a file that is not a key) it asks plain gcloud for the signed-in account's token", () => {
  const key = path.join("/home/m", ".config", "gcloud", "application_default_credentials.json");
  for (const files of [{}, { [key]: JSON.stringify({ type: "authorized_user" }) }, { [key]: "not json" }]) {
    const { machine, ran } = fakeMachine(files);
    gcloudToken(machine);
    assert.deepEqual(ran, [{ command: "gcloud", args: ["auth", "print-access-token"] }]);
  }
});

test("3.20 · the query reads the configured project's configured billing table", () => {
  assert.match(spendQuery(now, CONFIG), /FROM `demo-project-1\.billing_export\.gcp_billing_export_v1_000000_000000_000000`/);
  const other = spendQuery(now, OTHER);
  assert.match(other, /FROM `other-project-2\.billing_export\.gcp_billing_export_v1_111111_111111_111111`/);
  assert.doesNotMatch(other, /demo-project-1|000000_000000/);
});

test("3.21 · the listing and the query are asked of the configured project, the query is that config's own, and only the configured table counts as the export", async () => {
  const listed = fakeFetch([OTHER.billingTable]);
  await readSpendRows(now, OTHER, { fetch: listed.fetch, token: () => "t" });
  assert.deepEqual(listed.sent.map((s) => s.url), [
    "https://bigquery.googleapis.com/bigquery/v2/projects/other-project-2/datasets/billing_export/tables",
    "https://bigquery.googleapis.com/bigquery/v2/projects/other-project-2/queries",
  ]);
  assert.equal((listed.sent[1]?.body as { query: string }).query, spendQuery(now, OTHER));

  const another = fakeFetch([CONFIG.billingTable]);
  assert.equal(await readSpendRows(now, OTHER, { fetch: another.fetch, token: () => "t" }), null);
  assert.equal(another.sent.length, 1);
});
