import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const BIN = fileURLToPath(new URL("./gcp-spend.ts", import.meta.url));
const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));

test("3.23 · the command run on a home with no config file exits 1, saying the read failed and naming factory.json, and prints no reading", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "spend-home-"));
  t.after(() => removeTemp(home));
  const env = { PATH: home, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot };
  const run = spawnSync(process.execPath, ["--import", "tsx", BIN], { cwd: PACKAGE, env, encoding: "utf8" });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /^gcp-spend: the read failed: .*factory\.json/m);
  assert.equal(run.stdout, "");
});

test("3.10 · the command prints the empty reason as its report when the configured project has no billing export, asking BigQuery with the token of the SDK's own gcloud", { skip: process.platform === "win32" && "platform:posix: the stand-in gcloud is a shell script" }, async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "spend-home-"));
  t.after(() => removeTemp(home));
  await mkdir(path.join(home, ".storytree"));
  await writeFile(path.join(home, ".storytree", "factory.json"), JSON.stringify({ gcpSpend: { project: "demo-project-1", billingTable: "gcp_billing_export_v1_000000_000000_000000", budget: 40 } }));
  const gcloud = path.join(home, "google-cloud-sdk", "bin", "gcloud");
  await mkdir(path.dirname(gcloud), { recursive: true });
  await writeFile(gcloud, "#!/bin/sh\necho the-token\n");
  await chmod(gcloud, 0o755);
  const saved = { HOME: process.env.HOME, GOOGLE_APPLICATION_CREDENTIALS: process.env.GOOGLE_APPLICATION_CREDENTIALS };
  const exitCode = process.exitCode;
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    process.exitCode = exitCode;
  });
  process.env.HOME = home;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const asked: [string, string | undefined][] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    asked.push([String(url), (init?.headers as Record<string, string> | undefined)?.Authorization]);
    return new Response(JSON.stringify({ tables: [] }), { status: 200 });
  });
  const out: string[] = [];
  const failed: string[] = [];
  t.mock.method(console, "log", (line: string) => void out.push(line));
  t.mock.method(console, "error", (line: string) => void failed.push(line));

  await import("./gcp-spend.js");

  assert.deepEqual(failed, []);
  assert.deepEqual(out.map((line) => JSON.parse(line)), [{ empty: true, reason: "billing export: no tables yet" }]);
  assert.deepEqual(asked, [["https://bigquery.googleapis.com/bigquery/v2/projects/demo-project-1/datasets/billing_export/tables", "Bearer the-token"]]);
});
