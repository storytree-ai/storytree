import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const STUBS = ["useradd", "usermod", "install", "systemctl", "runuser", "rm"];

let root, name, args, worldFile, callsFile, world;

function getent([, key]) {
  if (key !== world.agent && !world.users.includes(key)) return 2;
  console.log(`${key}:x:4242:4343::${world.home}:/bin/bash`);
  return 0;
}

function effect() {
  if (name === "useradd") {
    world.users.push(args.at(-1));
    writeFileSync(worldFile, JSON.stringify(world));
  }
  const line = [name, ...args];
  const inner = line.slice(line.indexOf("--") + 1);
  const path = inner.at(-1);
  if (!path.startsWith(`${root}${sep}`)) return 0;
  if (inner[0] === "ln") execFileSync("/usr/bin/ln", inner.slice(1));
  if (inner[0] === "mkdir") mkdirSync(path, { recursive: true });
  if (inner[0] === "rm") rmSync(path, { force: true });
  return 0;
}

function standIn() {
  if (name === "getent") return getent(args);
  appendFileSync(callsFile, `${JSON.stringify([name, ...args])}\n`);
  const count = readFileSync(callsFile, "utf8").split("\n").filter(Boolean).length;
  return count === world.failAt ? 1 : effect();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  [root, name, ...args] = process.argv.slice(2);
  worldFile = join(root, "world.json");
  callsFile = join(root, "calls.jsonl");
  world = JSON.parse(readFileSync(worldFile, "utf8"));
  process.exitCode = standIn();
}
