import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream, mkdirSync, writeFileSync } from "node:fs";
import { open, readdir, rm, stat, utimes } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";

import { renameIntoPlace } from "@storytree/file-replacement";

import { poolConfig } from "./pool-config.mjs";

const DAY = 24 * 60 * 60 * 1000;
const LANE_LOG = /^(pool|night|mintlib|gate)-.*\.(log|log\.gz|err|session)$/;
const TIMER_LOG = path.join("factory-health", "timer.log");
const USAGE = [
  "usage: node sweep.mjs [--dry-run] [--lanes <dir>]   sweep the lanes folder",
  "       node sweep.mjs install [--dry-run]           make its daily timer",
  "       node sweep.mjs --help                        print this",
].join("\n");

async function tailStart(file, size, limit) {
  const handle = await open(file, "r");
  try {
    const window = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(window, 0, limit + 1, size - limit - 1);
    const from = window.subarray(0, bytesRead);
    if (from[0] === 0x0a) return size - limit;
    const newline = from.indexOf(0x0a);
    return newline === -1 ? size : size - limit - 1 + newline + 1;
  } finally {
    await handle.close();
  }
}

async function keepFrom(file, start, size) {
  const temp = `${file}.cut`;
  const input = await open(file, "r");
  try {
    await pipeline(input.createReadStream({ start, end: size - 1, autoClose: false }), createWriteStream(temp));
  } finally {
    await input.close();
  }
  await renameIntoPlace(temp, file);
}

export async function sweep({ lanesDir, now = Date.now(), dryRun = false, timerLogLimit = 10 * 1024 * 1024, say = console.log }) {
  const out = (line) => say(dryRun ? `DRY RUN ${line}` : line);
  const deleted = [];
  const gzipped = [];
  let cut = null;
  for (const entry of await readdir(lanesDir, { withFileTypes: true })) {
    if (!entry.isFile() || !LANE_LOG.test(entry.name)) continue;
    const file = path.join(lanesDir, entry.name);
    const info = await stat(file);
    if (info.mtimeMs <= now - 30 * DAY) {
      out(`delete ${entry.name} ${info.size} B`);
      if (!dryRun) await rm(file);
      deleted.push({ name: entry.name, bytes: info.size });
    } else if (entry.name.endsWith(".log") && info.mtimeMs <= now - DAY) {
      out(`gzip ${entry.name} ${info.size} B`);
      if (!dryRun) {
        await pipeline(createReadStream(file), createGzip(), createWriteStream(`${file}.gz`));
        await utimes(`${file}.gz`, info.atime, info.mtime);
        await rm(file);
      }
      gzipped.push({ name: entry.name, bytes: info.size });
    }
  }
  const timer = path.join(lanesDir, TIMER_LOG);
  const timerInfo = await stat(timer).catch(() => null);
  if (timerInfo?.isFile() && timerInfo.size > timerLogLimit) {
    const start = await tailStart(timer, timerInfo.size, timerLogLimit);
    cut = { name: TIMER_LOG, bytes: start };
    out(`cut ${TIMER_LOG} ${start} B`);
    if (!dryRun) await keepFrom(timer, start, timerInfo.size);
  }
  const sum = (files) => files.reduce((total, one) => total + one.bytes, 0);
  out(`total: deleted ${deleted.length} files ${sum(deleted)} B, gzipped ${gzipped.length} files ${sum(gzipped)} B, cut ${cut ? cut.bytes : 0} B`);
  return { deleted, gzipped, cut };
}

const option = (args, name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function install(args) {
  const dry = args.includes("--dry-run");
  const say = (line) => console.log(dry ? `DRY RUN ${line}` : line);
  const log = path.join(poolConfig().lanesDir, "sweep", "sweep.log");
  const linger = execFileSync("loginctl", ["show-user", userInfo().username, "-p", "Linger"], { encoding: "utf8" }).trim();
  if (linger !== "Linger=yes") throw new Error(`Linger is off, so a user timer stops at logout; the owner runs: sudo loginctl enable-linger ${userInfo().username}`);
  const service = [
    "[Unit]", "Description=Storytree: sweep finished lanes' logs from the lanes folder", "",
    "[Service]", "Type=oneshot", `ExecStart=${process.execPath} ${fileURLToPath(import.meta.url)}`,
    `StandardOutput=append:${log}`, `StandardError=append:${log}`, "",
  ].join("\n");
  const timer = ["[Unit]", "Description=Storytree: sweep the lanes folder daily", "", "[Timer]", "OnCalendar=*-*-* 03:30:00", "Persistent=true", "", "[Install]", "WantedBy=timers.target", ""].join("\n");
  const units = path.join(homedir(), ".config", "systemd", "user");
  for (const [file, text] of [["storytree-lanes-sweep.service", service], ["storytree-lanes-sweep.timer", timer]]) {
    say(`write ${path.join(units, file)}`);
    if (dry) console.log(text);
    else {
      mkdirSync(units, { recursive: true });
      mkdirSync(path.dirname(log), { recursive: true });
      writeFileSync(path.join(units, file), text);
    }
  }
  say("systemctl --user daemon-reload && systemctl --user enable --now storytree-lanes-sweep.timer");
  if (!dry) {
    execFileSync("systemctl", ["--user", "daemon-reload"]);
    execFileSync("systemctl", ["--user", "enable", "--now", "storytree-lanes-sweep.timer"]);
    console.log(execFileSync("systemctl", ["--user", "list-timers", "storytree-lanes-sweep.timer", "--no-pager"], { encoding: "utf8" }));
  }
}

const refused = (args) => args.find((arg, at) => {
  const installing = args[0] === "install";
  if (arg === "--dry-run" || (installing && at === 0)) return false;
  if (installing) return true;
  if (arg === "--lanes") return !args[at + 1] || args[at + 1].startsWith("--");
  return args[at - 1] !== "--lanes";
});

async function main(args) {
  if (args.includes("--help")) return console.log(USAGE);
  const bad = refused(args);
  if (bad !== undefined) throw new Error(`bad argument: ${bad}\n${USAGE}`);
  if (args[0] === "install") return install(args.slice(1));
  await sweep({ lanesDir: option(args, "lanes") ?? poolConfig().lanesDir, dryRun: args.includes("--dry-run") });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`sweep: ${error.message}`);
    process.exit(1);
  }
}
