import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "./testing.mjs";

delete process.env.AGENT_POOL_CONFIG;
delete process.env.LANES_DIR;
const { dayBytes, dayText, sampleOf, ticksOf } = await import("./tailscale-bytes.mjs");

const script = fileURLToPath(new URL("./tailscale-bytes.mjs", import.meta.url));

function sandbox(t, commands = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "tailscale-bytes-"));
  t.after(() => removeTemp(dir));
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  for (const [name, body] of Object.entries(commands)) {
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
  const inherited = { ...process.env };
  delete inherited.AGENT_POOL_CONFIG;
  delete inherited.LANES_DIR;
  const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...inherited, PATH: `${bin}:${process.env.PATH}`, HOME: dir, USERPROFILE: dir, ...env } });
  return { dir, run };
}

const tick = (t, ...peers) => ({ t, peers: peers.map(([host, tx, rx = 0]) => ({ key: `key-${host}`, host, tx, rx })) });

test("8.37 the box's Tailscale byte reading sums a UTC day's rises per peer, a counter that went down or a peer that dropped off counted from zero", () => {
  const ticks = [
    tick("2026-11-09T23:50:00.000Z", ["laptop", 1000, 10]),
    tick("2026-11-09T23:55:00.000Z", ["laptop", 1500, 20]),
    tick("2026-11-10T00:00:00.000Z", ["laptop", 1700, 30], ["runner", 50]),
    tick("2026-11-10T00:05:00.000Z", ["laptop", 2700, 30], ["runner", 80]),
    tick("2026-11-10T00:10:00.000Z", ["laptop", 400, 5], ["runner", 90]),
    tick("2026-11-10T00:15:00.000Z", ["runner", 90]),
    tick("2026-11-10T00:20:00.000Z", ["laptop", 600, 7], ["runner", 90]),
    tick("2026-11-10T01:00:00.000Z", ["laptop", 650, 7]),
    tick("2026-11-11T00:00:00.000Z", ["laptop", 9999, 99]),
  ];
  const reading = dayBytes(ticks, "2026-11-10");
  assert.deepEqual(reading, { day: "2026-11-10", ticks: 6, longestGapMinutes: 40, hosts: { laptop: { tx: 2250, rx: 22 }, runner: { tx: 90, rx: 0 } } });
  assert.deepEqual(dayBytes(ticks.slice(2, 4), "2026-11-10").hosts, { laptop: { tx: 1000, rx: 0 }, runner: { tx: 30, rx: 0 } }, "the log's first tick is a baseline only");
  assert.match(dayText(reading), /^2026-11-10 \(UTC\): 6 of 288 ticks, longest gap 40 min\n {2}laptop: sent 2\.3 KB \(2250 B\), received 0\.0 KB \(22 B\)\n {2}runner: sent/);
  assert.match(dayText({ ...reading, hosts: { runner: { tx: 5, rx: 0 }, laptop: { tx: 7e9, rx: 0 } } }), /\n {2}laptop: sent 7\.00 GB[^\n]*\n {2}runner:/, "the host the box sent most to comes first");
  assert.deepEqual(ticksOf(`${JSON.stringify(ticks[1])}\n{"t":"2026-11-10T00:0\n${JSON.stringify(ticks[0])}\n`), [ticks[0], ticks[1]], "a line cut short is skipped and the ticks come back in time order");
});

test("8.38 a Tailscale byte sample appends one line holding each online peer that carried bytes, by its key, from tailscale status --json", { skip: process.platform === "win32" && "platform:posix: a stand-in tailscale is a shell script" }, (t) => {
  const status = {
    Peer: {
      "nodekey:a": { HostName: "DemoLaptop", Online: true, TxBytes: 2048, RxBytes: 512 },
      "nodekey:b": { HostName: "DemoLaptop", Online: false, TxBytes: 0, RxBytes: 0 },
      "nodekey:c": { HostName: "funnel-ingress-node", Online: true, TxBytes: 0, RxBytes: 0 },
    },
  };
  assert.deepEqual(sampleOf(status, new Date("2026-11-10T00:05:00Z")), { t: "2026-11-10T00:05:00.000Z", peers: [{ key: "nodekey:a", host: "DemoLaptop", tx: 2048, rx: 512 }] });
  const { dir, run } = sandbox(t, { tailscale: `echo '${JSON.stringify(status)}'` });
  const log = path.join(dir, "out", "samples.jsonl");
  for (let n = 0; n < 2; n += 1) assert.equal(run(["sample", "--log", log]).status, 0);
  const ticks = ticksOf(readFileSync(log, "utf8"));
  assert.equal(ticks.length, 2, "each sample appends its own line");
  assert.deepEqual(ticks[1].peers, [{ key: "nodekey:a", host: "DemoLaptop", tx: 2048, rx: 512 }]);
  const day = run(["day", ticks[0].t.slice(0, 10), "--log", log]);
  assert.equal(day.status, 0, day.stderr);
  assert.match(day.stdout, /DemoLaptop: sent 0\.0 KB \(0 B\)/, "the reading reads the log the sampler wrote");
});

test("8.38 the reading reads the box's own log, yesterday's UTC day unless one is named, and refuses when nothing was sampled", (t) => {
  const { dir, run } = sandbox(t);
  const missing = run(["day"], { HOME: dir });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no samples at .*storytree-lanes[\\/]tailscale-bytes[\\/]samples\.jsonl/);
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const log = path.join(dir, "storytree-lanes", "tailscale-bytes", "samples.jsonl");
  mkdirSync(path.dirname(log), { recursive: true });
  writeFileSync(log, [tick(`${yesterday}T00:00:00.000Z`, ["laptop", 100]), tick(`${yesterday}T00:05:00.000Z`, ["laptop", 300])].map((one) => JSON.stringify(one)).join("\n"));
  const day = run(["day"], { HOME: dir });
  assert.equal(day.status, 0, day.stderr);
  assert.match(day.stdout, new RegExp(`^${yesterday} \\(UTC\\): 2 of 288 ticks[^\\n]*\\n {2}laptop: sent 0\\.2 KB \\(200 B\\)`));
});

test("8.38 the sampler's install writes a 5-minute systemd user timer that runs this script's sample, and refuses while lingering is off", { skip: process.platform === "win32" && "platform:posix: systemd user units, and stand-in loginctl and systemctl are shell scripts" }, (t) => {
  const calls = (dir) => path.join(dir, "calls");
  const { dir, run } = sandbox(t, { loginctl: "echo Linger=yes", systemctl: `echo "$@" >> "$(dirname "$0")/../calls"` });
  const dry = run(["install", "--dry-run"], { HOME: dir });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /OnCalendar=\*:0\/5/);
  assert.equal(existsSync(path.join(dir, ".config")), false, "a dry run writes nothing");
  assert.equal(existsSync(calls(dir)), false, "and starts nothing");
  const done = run(["install"], { HOME: dir });
  assert.equal(done.status, 0, done.stderr);
  const units = path.join(dir, ".config", "systemd", "user");
  assert.match(readFileSync(path.join(units, "storytree-tailscale-bytes.service"), "utf8"), new RegExp(`ExecStart=${process.execPath} ${script} sample`));
  assert.match(readFileSync(path.join(units, "storytree-tailscale-bytes.timer"), "utf8"), /OnCalendar=\*:0\/5/);
  assert.equal(existsSync(path.join(dir, "storytree-lanes", "tailscale-bytes")), true, "the samples' folder is made for the service's log");
  assert.match(readFileSync(calls(dir), "utf8"), /--user daemon-reload\n--user enable --now storytree-tailscale-bytes\.timer\n/);
  const off = sandbox(t, { loginctl: "echo Linger=no", systemctl: "exit 0" });
  const refused = off.run(["install"], { HOME: off.dir });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Linger is off.*sudo loginctl enable-linger/);
  assert.equal(existsSync(path.join(off.dir, ".config")), false, "nothing is written while lingering is off");
});

test("8.62 a Tailscale byte sample is kept in the lanes folder the pool configuration names, ~/storytree-lanes on a machine with no pool configuration", { skip: process.platform === "win32" && "platform:posix: a stand-in tailscale is a shell script" }, (t) => {
  for (const configured of [true, false]) {
    const { dir, run } = sandbox(t, { tailscale: `echo '{"Peer":{}}'` });
    if (configured) {
      mkdirSync(path.join(dir, ".storytree"));
      writeFileSync(path.join(dir, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/pool-elsewhere" }));
    }
    const done = run(["sample"]);
    assert.equal(done.status, 0, done.stderr);
    const lanes = configured ? "pool-elsewhere" : "storytree-lanes";
    const log = path.join(dir, lanes, "tailscale-bytes", "samples.jsonl");
    assert.ok(existsSync(log), `the sample is in ${log}`);
    assert.equal(ticksOf(readFileSync(log, "utf8")).length, 1);
    assert.equal(existsSync(path.join(dir, "storytree-lanes")), !configured, "nothing is written to ~/storytree-lanes when another folder is named");
  }
});
