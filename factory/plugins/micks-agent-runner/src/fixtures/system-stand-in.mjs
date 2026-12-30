import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const STUBS = ["useradd", "adduser", "groupadd", "addgroup", "usermod", "userdel", "deluser", "groupdel", "delgroup", "install", "cp", "mv", "rm",
  "rmdir", "unlink", "mkdir", "ln", "chmod", "chown", "chgrp", "systemctl", "systemd-tmpfiles", "loginctl", "runuser", "sudo", "su", "setpriv",
  "setfacl", "tee", "touch", "dd", "rsync", "curl"];
export const QUERIES = ["getent", "id"];

let root, name, args, worldFile, callsFile, world;

const user = (login, uid, gid, group) => ({ login, uid, gid, group });
const known = (key) => {
  if (key === world.agent || key === "4242") return user(world.agent, 4242, 4343, world.group);
  if (world.users.includes(key)) return user(key, 990, 990, key);
  return undefined;
};

function getent([database, key]) {
  if (database === "passwd") {
    const found = known(key);
    if (!found) return 2;
    const home = found.login === world.agent ? world.home : "/nonexistent";
    console.log(`${found.login}:x:${found.uid}:${found.gid}::${home}:/bin/bash`);
    return 0;
  }
  if (key === world.group || key === "4343") console.log(`${world.group}:x:4343:`);
  else if (world.users.includes(key) || world.groups.includes(key)) console.log(`${key}:x:990:`);
  else return 2;
  return 0;
}

function id(all) {
  const flags = all.filter((arg) => arg.startsWith("-")).join("");
  const asked = all.find((arg) => !arg.startsWith("-"));
  const found = asked === undefined ? user("root", 0, 0, "root") : known(asked);
  if (!found) {
    console.error(`id: '${asked}': no such user`);
    return 1;
  }
  if (flags.includes("G")) console.log(flags.includes("n") ? found.group : found.gid);
  else if (flags.includes("g")) console.log(flags.includes("n") ? found.group : found.gid);
  else if (flags.includes("u")) console.log(flags.includes("n") ? found.login : found.uid);
  else console.log(`uid=${found.uid}(${found.login}) gid=${found.gid}(${found.group}) groups=${found.gid}(${found.group})`);
  return 0;
}

const inside = (path) => resolve(path).startsWith(`${root}${sep}`);
const operands = (rest) => rest.filter((arg, at) => !arg.startsWith("-") && !/^-[a-zA-Z]*[mogt]$/.test(rest[at - 1] ?? ""));
const short = (rest, letter) => rest.some((arg) => arg.startsWith("-") && !arg.startsWith("--") && arg.includes(letter));

function effect() {
  const line = [name, ...args];
  if (["useradd", "adduser", "groupadd", "addgroup"].includes(name)) {
    const list = name.includes("group") ? world.groups : world.users;
    const login = args.at(-1);
    if (list.includes(login)) {
      console.error(`${name}: '${login}' already exists`);
      return short(args, "f") ? 0 : 9;
    }
    list.push(login);
    writeFileSync(worldFile, JSON.stringify(world));
    return 0;
  }
  const at = line.findIndex((word) => ["ln", "mkdir", "install", "rm", "unlink"].includes(word));
  if (at < 0) return 0;
  const command = line[at];
  const rest = line.slice(at + 1);
  const paths = operands(rest);
  if (command === "ln") {
    const [target, link] = paths.slice(-2);
    if (!inside(link)) return 0;
    if (short(rest, "f") || rest.includes("--force")) rmSync(link, { force: true });
    symlinkSync(target, link);
  } else if (command === "mkdir") {
    for (const path of paths.filter(inside)) mkdirSync(path, { recursive: short(rest, "p") || rest.includes("--parents") });
  } else if (command === "install") {
    if (short(rest, "d") || rest.includes("--directory")) for (const path of paths.filter(inside)) mkdirSync(path, { recursive: true });
  } else {
    for (const path of paths.filter(inside)) {
      if (existsSync(dirname(path))) rmSync(path, { recursive: short(rest, "r") || short(rest, "R"), force: short(rest, "f") || command === "rm" });
    }
  }
  return 0;
}

function standIn() {
  if (name === "getent") return getent(args);
  if (name === "id") return id(args);
  appendFileSync(callsFile, `${JSON.stringify([name, ...args])}\n`);
  const count = readFileSync(callsFile, "utf8").split("\n").filter(Boolean).length;
  if (count === world.failAt) {
    console.error(`${name}: stand-in failure at command ${count}`);
    return 1;
  }
  try { return effect(); }
  catch (error) {
    console.error(`${name}: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  [root, name, ...args] = process.argv.slice(2);
  worldFile = join(root, "world.json");
  callsFile = join(root, "calls.jsonl");
  world = JSON.parse(readFileSync(worldFile, "utf8"));
  process.exitCode = standIn();
}
