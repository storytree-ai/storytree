import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { SpendConfig } from "./config.js";
import { addDays, rowsFromResponse, spendReading, sydneyDay, type SpendReading, type SpendRow } from "./reading.js";

const DATASET = "billing_export";

export function spendQuery(now: Date, { project, billingTable }: SpendConfig): string {
  const today = sydneyDay(now);
  const month = today.slice(0, 7).replace("-", "");
  return `SELECT invoice.month, CAST(DATE(usage_start_time, 'Australia/Sydney') AS STRING), IFNULL(project.id, '(no project)'),
  service.description, currency, cost_type,
  SUM(cost + IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)),
  FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', MAX(usage_end_time))
FROM \`${project}.${DATASET}.${billingTable}\`
WHERE DATE(_PARTITIONTIME) >= '${addDays(today, -45)}'
  AND (invoice.month = '${month}' OR DATE(usage_start_time, 'Australia/Sydney') >= '${addDays(today, -12)}')
GROUP BY 1, 2, 3, 4, 5, 6`;
}

export interface Machine {
  env: NodeJS.ProcessEnv;
  home: string;
  exists: (file: string) => boolean;
  readFile: (file: string) => string;
  run: (command: string, args: string[]) => string;
}

const thisMachine: Machine = {
  env: process.env,
  home: homedir(),
  exists: existsSync,
  readFile: (file) => readFileSync(file, "utf8"),
  run: (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" }),
};

export function gcloudToken(machine: Machine = thisMachine): string {
  const sdkCopy = path.join(machine.home, "google-cloud-sdk", "bin", "gcloud");
  const gcloud = machine.exists(sdkCopy) ? sdkCopy : "gcloud";
  const key = machine.env.GOOGLE_APPLICATION_CREDENTIALS || path.join(machine.home, ".config", "gcloud", "application_default_credentials.json");
  const args = ["auth", "print-access-token"];
  if (machine.exists(key) && isServiceAccountKey(machine.readFile(key))) args.push(`--credential-file-override=${key}`);
  return machine.run(gcloud, args).trim();
}

function isServiceAccountKey(text: string): boolean {
  try {
    return (JSON.parse(text) as { type?: unknown }).type === "service_account";
  } catch {
    return false;
  }
}

interface BigQueryReply {
  error?: { message?: string };
  tables?: { tableReference: { tableId: string } }[];
  jobComplete?: boolean;
  rows?: { f: { v: string | null }[] }[];
}

async function call(fetch: typeof globalThis.fetch, url: string, auth: string, body?: unknown): Promise<BigQueryReply> {
  const headers = { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" };
  const response = await fetch(url, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  const json = (await response.json()) as BigQueryReply;
  if (!response.ok) throw new Error(`BigQuery ${response.status}: ${json.error?.message ?? JSON.stringify(json)}`);
  return json;
}

export async function readSpendRows(now: Date, config: SpendConfig, { fetch = globalThis.fetch, token = () => gcloudToken() }: { fetch?: typeof globalThis.fetch; token?: () => string } = {}): Promise<SpendRow[] | null> {
  const auth = token();
  const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${config.project}`;
  const tables = await call(fetch, `${base}/datasets/${DATASET}/tables`, auth);
  if (!(tables.tables ?? []).some((t) => t.tableReference.tableId === config.billingTable)) return null;
  const reply = await call(fetch, `${base}/queries`, auth, { query: spendQuery(now, config), useLegacySql: false, location: "australia-southeast1", timeoutMs: 60000 });
  return rowsFromResponse(reply);
}

export function spendReport(rows: SpendRow[] | null, now: Date, config: SpendConfig): SpendReading | { empty: true; reason?: string } {
  return rows === null ? { empty: true, reason: "billing export: no tables yet" } : spendReading(rows, now, config);
}
