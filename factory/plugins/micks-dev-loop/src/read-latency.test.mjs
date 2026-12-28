import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { WAIT_LIMIT_MS } from "./heavy-lock.mjs";
import { reach } from "./reach.mjs";
import { leaseHome } from "./testing/lease-home.mjs";
import { storytree as checkout } from "./testing.mjs";
import { seedLagProject } from "./lag-seed.mjs";
import { measureReads } from "./read-latency.mjs";

const { connect } = await reach(checkout, "@storytree/library");

test("8.1 every query is counted and delayed, seeding is neither, and the reported time is the median", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const project = `t-${randomBytes(4).toString("hex")}`;
  const storytree = await connect({ url });
  const timers = t.mock.method(globalThis, "setTimeout");
  const addedWaits = () => timers.mock.calls.filter(({ arguments: args }) => args[1] === 40);
  try {
    await seedLagProject(storytree, url, project, { arcs: 3, incrementsPerArc: 2, stories: 1 });
    const times = [0, 90, 100, 110, 200, 230];
    const clock = t.mock.method(performance, "now", () => times.shift());
    const quick = await measureReads({ storytree, project, delayMs: 0, rounds: 3, reads: ["arcViews"] });
    clock.mock.restore();
    assert.equal(addedWaits().length, 0, "neither the seed nor the undelayed read adds latency");
    const slow = await measureReads({ storytree, project, delayMs: 40, rounds: 1, reads: ["arcViews"] });
    const [fast] = quick.filter(({ read }) => read === "arcViews");
    const [delayed] = slow.filter(({ read }) => read === "arcViews");
    assert.equal(fast.ms, 30, "report the median of the measured rounds");
    assert.ok(fast.queries > 0, "the read's queries are counted");
    assert.equal(delayed.queries, fast.queries, "the same queries, whatever the delay");
    assert.equal(addedWaits().length, delayed.queries, "every counted query requests the full 40 ms delay");
    assert.ok(delayed.ms >= 20, `${delayed.ms} ms with 40 ms added per query`);
  } finally {
    await storytree.dropProject(project).catch(() => {});
    await storytree.close();
  }
});

test("8.1 pnpm lag:reads reports the same query count with and without added latency", (t) => {
  const env = { ...process.env, ...leaseHome(t) };
  const run = (delay) => execFileSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./read-latency.mjs", import.meta.url)), "--delay", String(delay), "--rounds", "3", "--reads", "arcViews"], {
    cwd: checkout, env, encoding: "utf8", timeout: WAIT_LIMIT_MS,
  });
  const reports = [run(0), run(40)];
  const rows = reports.map((report, i) => {
    assert.match(report, new RegExp(`lag:reads: ${i * 40} ms added per query, median of 3`));
    const row = report.match(/^arcViews\s+(\d+)\s+(\d+)$/m);
    assert.ok(row, report);
    return { queries: Number(row[1]), ms: Number(row[2]) };
  });
  assert.ok(rows[0].queries > 0);
  assert.equal(rows[1].queries, rows[0].queries);
});
