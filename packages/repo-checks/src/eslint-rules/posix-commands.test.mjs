import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["posix-commands"];
const RULE = "storytree/posix-commands";
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shaped = (messageId, data = {}) => new RegExp(`^${rule.meta.messages[messageId].split(/\{\{\s*(\w+)\s*\}\}/).map((part, at) => at % 2 === 0 ? escaped(part) : data[part] === undefined ? "[\\s\\S]+?" : escaped(String(data[part]))).join("")}$`);
const lint = ({ valid, invalid }, extension = "mjs") => {
  const cases = [...valid.map((entry) => ({ errors: [], ...(typeof entry === "string" ? { code: entry } : entry) })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, filename = `packages/x/src/case.${extension}` }) => ({ file: filename, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, errors } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), errors.map(({ line }) => line), `case ${index}: ${code}`);
    hits.forEach((hit, at) => {
      const { messageId, data, message } = errors[at];
      assert.match(hit.message, message ?? shaped(messageId, data), `case ${index}: ${code}`);
    });
  });
};
const SOURCE = "packages/procs/src/scan.mjs";
const HEADER = [
  `import { exec, execFile, execFileSync, execSync, spawnSync } from "node:child_process";`,
  `import { promisify } from "node:util";`,
  `const run = promisify(execFile);`,
].join("\n");
const source = (...lines) => [HEADER, ...lines].join("\n");
const refused = (command, line, code, filename = SOURCE) => ({ code, filename, errors: [{ messageId: "unbranched", data: { command }, line }] });
const passes = (code, filename = SOURCE) => ({ code, filename });

test("8.16 · storytree/posix-commands refuses ps, lsof, pgrep or pkill as a call's first string argument, the first word of any segment (after |, &&, || or ;) of an exec or execSync command string, or the first word of any segment of the script sh, bash, /bin/sh or /bin/bash runs with -c, optional calls and TypeScript included, with no platform branch around it (a non-platform ternary or earlier if, an earlier if false on Windows such as process.platform === \"linux\", !== \"win32\", !(=== \"win32\"), \"linux\" || \"darwin\" or !(\"win32\" || any), or an old // posix-only: line, is none), its message naming the command, escape_3d876fe9f3df, a process.platform branch and // eslint-disable-next-line storytree/posix-commands -- <why>", () => {
  const message = rule?.meta?.messages?.unbranched ?? "";
  assert.match(message, /\{\{\s*command\s*\}\}/, "names the command");
  assert.match(message, /escape_3d876fe9f3df/);
  assert.match(message, /process\.platform/);
  assert.match(message, /\/\/ eslint-disable-next-line storytree\/posix-commands -- /);

  lint({
    valid: [],
    invalid: [
      refused("ps", 5, source(`export const scan = async () => {`, `  const { stdout } = await run("ps", ["-eo", "pid=,args="], { maxBuffer: 64 * 1024 * 1024 });`, `  return stdout;`, `};`)),
      refused("lsof", 4, source(`export const holders = (port) => execFileSync("lsof", ["-i", ":" + port]);`)),
      refused("ps", 4, source(`export const find = () => execSync("ps -eo pid,args");`)),
      refused("pkill", 4, source(`export const stop = () => exec("pkill -f watch.mjs");`)),
      refused("lsof", 4, source("export const held = (cp, port) => cp.execSync(`lsof -i :${port}`);")),
      refused("pgrep", 4, source(`export const maybe = (look) => look?.("pgrep", ["node"]);`)),
      refused("pkill", 5, source(`// posix-only: runs only on the Mint box`, `export const box = () => run("pkill", ["-f", "watch.mjs"]);`)),
      refused("pgrep", 6, source(`export async function look(name) {`, `  if (name === "") return [];`, `  return run("pgrep", [name]);`, `}`)),
      refused("ps", 4, source(`export const ready = (on) => (on ? run("ps", ["-A"]) : null);`)),
      refused("ps", 4, source(`export const both = (on) => on && spawnSync("ps", ["-A"]);`)),
      refused("pgrep", 4, source(`export const stop = () => execFileSync("sh", ["-c", "pgrep -f -- \\"[p]ostgres.*-D /data\\" | xargs -r kill -TERM"]);`)),
      refused("pkill", 4, source(`export const stop = () => spawnSync("bash", ["-c", "pkill -f watch.mjs"]);`)),
      refused("lsof", 4, source(`export const held = () => run("/bin/sh", ["-c", "echo hi && lsof -i :5432"]);`)),
      refused("ps", 4, source(`export const all = () => execFileSync("/bin/bash", ["-c", "true || ps -A"]);`)),
      refused("ps", 4, source(`export const find = () => execSync("git status; ps -A");`)),
      refused("pgrep", 4, source(`export const look = () => exec("cat names | pgrep -f node");`)),
      refused("ps", 6, source(`export function alive() {`, `  if (process.platform === "linux") return false;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      refused("ps", 6, source(`export function scan() {`, `  if (process.platform !== "win32") return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      refused("ps", 6, source(`export function scan() {`, `  if (!(process.platform === "win32")) return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      refused("ps", 6, source(`export function scan() {`, `  if (process.platform === "linux" || process.platform === "darwin") return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      refused("ps", 6, source(`export function scan(force) {`, `  if (!(process.platform === "win32" || force)) return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
    ],
  });

  lint({
    valid: [],
    invalid: [
      refused("ps", 2, `import { spawnSync } from "node:child_process";\nexport const all = (): Buffer => spawnSync("ps", ["-A"]).stdout;`, "apps/desk/src/main.ts"),
    ],
  }, "ts");
});

test("8.16 · storytree/posix-commands passes a command under a platform test (ternary, if, else if, logical, or an earlier if in its block whose test reads platform, win32 or windows and can be true on Windows, such as === \"win32\", !== \"linux\", \"win32\" || any, \"linux\" || an unknown test or its negation, or !! of an unknown test), git and psql, a command named only in a comment, a longer string or a later word of a shell string or segment, a sh -c script with none first in a segment, another program's -c, and any call in a test file or outside packages/ and apps/", () => {
  const unbranched = source(`export const scan = () => run("ps", ["-A"]);`);
  const hitsAt = oxlint.ruleHits(["packages/procs/src/scan.mjs", "packages/procs/src/scan.test.mjs", "scripts/scan.mjs"].map((file) => ({ file, text: unbranched })))
    .map((hits) => hits.map(({ line, rule: id }) => `${line} ${id}`));
  assert.deepEqual(hitsAt, [["4 storytree/posix-commands"], [], []]);

  lint({
    valid: [
      passes(source(`export const list = (platform) => (platform === "win32" ? run("tasklist", []) : run("ps", ["-A"]));`)),
      passes(source(
        `export function open(pid) {`,
        `  if (process.platform === "win32") {`,
        `    return run("tasklist", []);`,
        `  } else if (process.platform === "darwin") {`,
        `    execFileSync("ps", ["-p", String(pid)]);`,
        `  }`,
        `}`,
      )),
      passes(source(`export const some = () => process.platform !== "win32" && run("pgrep", ["node"]);`)),
      passes(source(`export async function pids() {`, `  if (process.platform === "win32") return [];`, `  return run("ps", ["-eo", "pid="]);`, `}`)),
      passes(source(
        `export async function holders(port, windows = process.platform === "win32") {`,
        `  if (windows) return run("netstat", ["-ano"]);`,
        `  const { stdout } = await run("lsof", ["-i", ":" + port]);`,
        `  return stdout;`,
        `}`,
      )),
      passes(source(`export const head = () => execFileSync("git", ["rev-parse", "HEAD"]);`)),
      passes(source(`export const status = () => execSync("git status");`)),
      passes(source(`export const query = () => run("psql", ["-c", "select 1"]);`)),
      passes(source(`export const shell = () => execSync("psql -c 1");`)),
      passes(source(`export const said = () => execSync("echo ps");`)),
      passes(source(`export function scan() {`, `  if (process.platform !== "linux") return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      passes(source(`export function scan(force) {`, `  if (process.platform === "win32" || force) return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      passes(source(`export function scan(force) {`, `  if (process.platform === "linux" || force) return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      passes(source(`export function scan(force) {`, `  if (!(process.platform === "linux" || force)) return;`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      passes(source(`export function scan() {`, `  if (!!process.platform.match(/^win/)) return [];`, `  return execFileSync("ps", ["-A"]);`, `}`)),
      passes(source(`export const sh = () => execFileSync("sh", ["-c", "git status"]);`)),
      passes(source(`export const later = () => execFileSync("sh", ["-c", "echo ps && git log"]);`)),
      passes(source(`export const segments = () => execSync("git status; psql -c 1");`)),
      passes(source(`export const other = () => execFileSync("node", ["-c", "ps -A"]);`)),
      passes(source(`export function kill() {`, `  if (process.platform !== "win32") execFileSync("sh", ["-c", "pgrep node | xargs kill"]);`, `}`)),
      passes(source(`export const whole = () => execFileSync("ps -A");`)),
      passes(source(`export const note = "ps -A lists every process";`, `// run("ps", ["-A"]) on the box`)),
      passes(unbranched, "packages/procs/src/scan.test.mjs"),
      passes(unbranched, "scripts/scan.mjs"),
      passes(unbranched, "docs/packages/scan.mjs"),
    ],
    invalid: [refused("ps", 4, unbranched, "packages/procs/src/scan.mjs")],
  });

  lint({
    valid: [passes(`import { spawnSync } from "node:child_process";\nspawnSync("lsof", []);`, "apps/desk/src/main.test.ts")],
    invalid: [],
  }, "ts");
});

test("8.16 · through pnpm lint's config, an unbranched lsof in a package's source is one storytree/posix-commands hit at its line naming lsof, escape_3d876fe9f3df, process.platform and the line disable, and // eslint-disable-next-line storytree/posix-commands -- <why> on the line before it leaves none", () => {
  const call = `export const holders = (port) => execFileSync("lsof", ["-i", ":" + port]);`;

  const [hits] = oxlint.ruleHits([{ file: "packages/procs/src/scan.mjs", text: source(call) }]);
  const [hatched] = oxlint.ruleHits([{ file: "packages/procs/src/scan.mjs", text: source(`// eslint-disable-next-line storytree/posix-commands -- only the Mint box runs it`, call) }]);
  assert.deepEqual(hits.map(({ line, rule: id }) => `${line} ${id}`), ["4 storytree/posix-commands"]);
  assert.match(hits[0].message, /\blsof\b/);
  assert.match(hits[0].message, /escape_3d876fe9f3df/);
  assert.match(hits[0].message, /process\.platform/);
  assert.match(hits[0].message, /\/\/ eslint-disable-next-line storytree\/posix-commands -- /);

  assert.deepEqual(hatched, []);
});

test("8.16 · storytree/posix-commands reads a segment's command after its leading keywords, NAME=value words and wrappers, named bare or by path with their options, in exec and sh -c strings and in a wrapper call's literal argument array, a wrapped sh -c included, and passes a ps that is another command's argument or only looked up, and a wrapper running another command", () => {
  lint({
    valid: [
      passes(source(`export const said = () => execSync("echo sudo ps");`)),
      passes(source(`export const found = () => execSync("command -v lsof");`)),
      passes(source(`export const query = () => execSync("sudo psql -c 1");`)),
      passes(source(`export const head = () => run("sudo", ["git", "status"]);`)),
      passes(source(`export const query = () => run("timeout", ["5", "psql", "-c", "select 1"]);`)),
      passes(source(`export const said = () => run("env", ["A=1", "echo", "ps"]);`)),
      passes(source(`export const found = () => run("command", ["-v", "ps"]);`)),
      passes(source(`export const said = () => run("echo", ["ps"]);`)),
      passes(source(`export const any = (args) => run("sudo", args);`)),
      passes(source(`export const later = () => execFileSync("timeout", ["5", "sh", "-c", "echo ps"]);`)),
    ],
    invalid: [
      refused("lsof", 4, source(`export const held = () => execSync("sudo lsof -i :5432");`)),
      refused("ps", 4, source(`export const all = () => execSync("if ps -A; then echo; fi");`)),
      refused("ps", 4, source(`export const all = () => execSync("{ ps -A; }");`)),
      refused("pgrep", 4, source(`export const look = () => exec("timeout 5 pgrep node");`)),
      refused("ps", 4, source(`export const all = () => execSync("git status && LANG=C ps -A");`)),
      refused("ps", 4, source(`export const all = () => execSync("/usr/bin/env ps -A");`)),
      refused("ps", 4, source(`export const all = () => execFileSync("sh", ["-c", "true; nohup ps -A"]);`)),
      refused("pkill", 4, source(`export const stop = () => run("sudo", ["pkill", "-f", "watch.mjs"]);`)),
      refused("ps", 4, source(`export const all = () => run("timeout", ["5", "ps", "-A"]);`)),
      refused("lsof", 4, source(`export const held = () => execFileSync("/usr/bin/sudo", ["-u", "me", "nice", "-n", "5", "lsof", "-i"]);`)),
      refused("pgrep", 4, source(`export const look = () => execFileSync("timeout", ["5", "sh", "-c", "sudo pgrep node"]);`)),
      refused("ps", 4, source(`export const all = () => spawnSync("env", ["A=1", "bash", "-c", "ps -A"]);`)),
    ],
  });
});
