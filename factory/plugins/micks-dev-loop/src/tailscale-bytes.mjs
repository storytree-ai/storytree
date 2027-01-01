import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { poolConfig } from "micks-agent-runner/pool-config";

const LOG = path.join(poolConfig().lanesDir, "tailscale-bytes", "samples.jsonl");
const PERIOD_MINUTES = 5;

export function sampleOf(status, at = new Date()) {
  const peers = Object.entries(status.Peer ?? {})
    .filter(([, peer]) => peer.Online && ((peer.TxBytes ?? 0) > 0 || (peer.RxBytes ?? 0) > 0))
    .map(([key, peer]) => ({ key, host: peer.HostName, tx: peer.TxBytes ?? 0, rx: peer.RxBytes ?? 0 }));
  return { t: at.toISOString(), peers };
}

export function ticksOf(text) {
  const ticks = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const tick = JSON.parse(line);
      if (typeof tick.t === "string" && Array.isArray(tick.peers)) ticks.push(tick);
    } catch {
    }
  }
  return ticks.sort((a, b) => a.t.localeCompare(b.t));
}

export function dayBytes(ticks, day) {
  const hosts = {};
  let previous;
  let count = 0;
  let longestGapMs = 0;
  for (const tick of ticks) {
    const inDay = tick.t.slice(0, 10) === day;
    if (inDay) {
      count += 1;
      if (previous !== undefined) longestGapMs = Math.max(longestGapMs, Date.parse(tick.t) - Date.parse(previous.t));
    }
    if (inDay && previous !== undefined) {
      const before = new Map(previous.peers.map((peer) => [peer.key, peer]));
      for (const peer of tick.peers) {
        const was = before.get(peer.key);
        const rise = (now, then) => (then === undefined || now < then ? now : now - then);
        const sum = (hosts[peer.host] ??= { tx: 0, rx: 0 });
        sum.tx += rise(peer.tx, was?.tx);
        sum.rx += rise(peer.rx, was?.rx);
      }
    }
    previous = tick;
  }
  return { day, ticks: count, longestGapMinutes: Math.round(longestGapMs / 60000), hosts };
}

const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e3).toFixed(1)} KB`);

export function dayText({ day, ticks, longestGapMinutes, hosts }) {
  const lines = [`${day} (UTC): ${ticks} of ${(24 * 60) / PERIOD_MINUTES} ticks, longest gap ${longestGapMinutes} min`];
  const rows = Object.entries(hosts).sort(([, a], [, b]) => b.tx - a.tx);
  if (rows.length === 0) lines.push("  no peer carried bytes");
  for (const [host, { tx, rx }] of rows) lines.push(`  ${host}: sent ${size(tx)} (${tx} B), received ${size(rx)} (${rx} B)`);
  return lines.join("\n");
}

const option = (args, name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function sample(args) {
  const log = option(args, "log") ?? LOG;
  const status = JSON.parse(execFileSync("tailscale", ["status", "--json"], { encoding: "utf8" }));
  mkdirSync(path.dirname(log), { recursive: true });
  appendFileSync(log, `${JSON.stringify(sampleOf(status))}\n`);
}

function day(args) {
  const log = option(args, "log") ?? LOG;
  const named = args.find((arg) => /^\d{4}-\d{2}-\d{2}$/.test(arg));
  const which = named ?? new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  if (!existsSync(log)) throw new Error(`no samples at ${log}: is the timer installed (install)?`);
  console.log(dayText(dayBytes(ticksOf(readFileSync(log, "utf8")), which)));
}

function install(args) {
  const dry = args.includes("--dry-run");
  const say = (line) => console.log(dry ? `DRY RUN ${line}` : line);
  const linger = execFileSync("loginctl", ["show-user", userInfo().username, "-p", "Linger"], { encoding: "utf8" }).trim();
  if (linger !== "Linger=yes") throw new Error(`Linger is off, so a user timer stops at logout; the owner runs: sudo loginctl enable-linger ${userInfo().username}`);
  const service = [
    "[Unit]", "Description=Storytree: sample the bytes the box exchanges with each Tailscale peer", "",
    "[Service]", "Type=oneshot", `ExecStart=${process.execPath} ${fileURLToPath(import.meta.url)} sample`, "TimeoutStartSec=2min",
    `StandardError=append:${path.join(path.dirname(LOG), "sample.log")}`, "",
  ].join("\n");
  const timer = ["[Unit]", `Description=Storytree: sample Tailscale's per-peer bytes every ${PERIOD_MINUTES} minutes`, "", "[Timer]", `OnCalendar=*:0/${PERIOD_MINUTES}`, "AccuracySec=10s", "", "[Install]", "WantedBy=timers.target", ""].join("\n");
  const units = path.join(homedir(), ".config", "systemd", "user");
  for (const [file, text] of [["storytree-tailscale-bytes.service", service], ["storytree-tailscale-bytes.timer", timer]]) {
    say(`write ${path.join(units, file)}`);
    if (dry) console.log(text);
    else {
      mkdirSync(units, { recursive: true });
      mkdirSync(path.dirname(LOG), { recursive: true });
      writeFileSync(path.join(units, file), text);
    }
  }
  say("systemctl --user daemon-reload && systemctl --user enable --now storytree-tailscale-bytes.timer");
  if (!dry) {
    execFileSync("systemctl", ["--user", "daemon-reload"]);
    execFileSync("systemctl", ["--user", "enable", "--now", "storytree-tailscale-bytes.timer"]);
    console.log(execFileSync("systemctl", ["--user", "list-timers", "storytree-tailscale-bytes.timer", "--no-pager"], { encoding: "utf8" }));
  }
}

function main(args) {
  const [verb = "day", ...rest] = args;
  if (verb === "sample") return sample(rest);
  if (verb === "install") return install(rest);
  if (verb === "day") return day(rest);
  throw new Error("usage: lag-instruments tailscale -- [day [YYYY-MM-DD] [--log <file>] | sample [--log <file>] | install [--dry-run]]");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`tailscale-bytes: ${error.message}`);
    process.exit(1);
  }
}
