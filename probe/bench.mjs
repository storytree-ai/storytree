import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { dropTestDatabases } from "../packages/local-postgres/src/testing/drop.ts";
import { start } from "../packages/local-postgres/src/index.ts";
import { connect } from "../packages/library/src/project/index.ts";

const out = process.argv[2] ?? "bench.json";
const server = await start({
  dataDir: path.join(mkdtempSync(path.join(tmpdir(), "db-bench-")), "data"),
  owner: "a test database bench", signIn: "client", superuserUrl: true,
  settings: { fsync: "off", synchronous_commit: "off", full_page_writes: "off", max_connections: "300" },
});
process.env.STORYTREE_TEST_PG_URL = server.url;
process.env.STORYTREE_TEST_PG_ADMIN_URL = server.superuserUrl;
const probe = globalThis.__dbProbe;
let sink;
const time = probe.time.bind(probe);
probe.time = async (k, db, body) => {
  const from = performance.now();
  try { return await time(k, db, body); } finally { sink?.push([k, performance.now() - from]); }
};
const ARMS = { today: {}, "copy, wal_log": { template: "1", strategy: "WAL_LOG" }, "copy, file_copy": { template: "1", strategy: "FILE_COPY" } };
const rows = [];
const phases = [];
const once = async (arm, together, keep) => {
  const name = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url: server.url });
  await storytree.listProjects();
  const from = performance.now();
  const project = await storytree.openProject(name);
  const open = performance.now() - from;
  await project.close();
  await storytree.close();
  const dropping = performance.now();
  await dropTestDatabases([`storytree_${name}`]);
  if (keep) rows.push({ arm, together, open, drop: performance.now() - dropping });
};
try {
  const until = Date.now() + Number(process.env.BENCH_MS ?? 60_000);
  for (let round = 0; Date.now() < until; round++) {
    for (const together of [1, 4]) {
      for (const arm of Object.keys(ARMS).map((name) => [Math.random(), name]).sort((a, b) => a[0] - b[0]).map(([, name]) => name)) {
        Object.assign(probe, { template: undefined, strategy: undefined }, ARMS[arm]);
        sink = [];
        await Promise.all(Array.from({ length: together }, () => once(arm, together, round > 0)));
        if (round > 0) for (const [k, ms] of sink) phases.push({ arm, together, k, ms });
      }
    }
  }
} finally {
  await server.stop();
}
const stat = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return { n: s.length, mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(1), median: +s[Math.floor(s.length / 2)].toFixed(1), p90: +s[Math.floor(s.length * 0.9)].toFixed(1) };
};
const table = {};
for (const together of [1, 4]) {
  for (const arm of Object.keys(ARMS)) {
    const mine = rows.filter((row) => row.arm === arm && row.together === together);
    const of = phases.filter((p) => p.arm === arm && p.together === together);
    const row = (table[`${arm}, ${together} at once`] = { "whole open": stat(mine.map((r) => r.open)), "whole drop": stat(mine.map((r) => r.drop)) });
    for (const k of new Set(of.map((p) => p.k))) row[k] = stat(of.filter((p) => p.k === k).map((p) => p.ms));
  }
}
writeFileSync(out, JSON.stringify({ platform: process.platform, table, rows, phases }));
for (const [key, value] of Object.entries(table)) console.log(`${key} (n=${value["whole open"].n}), mean/median ms:`, Object.entries(value).map(([k, s]) => `${k} ${s.mean}/${s.median}`).join(" · "));
process.exit(0);
