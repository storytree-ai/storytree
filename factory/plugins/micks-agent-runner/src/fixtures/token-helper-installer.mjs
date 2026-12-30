import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { APP, KEYS } from "./github-app.mjs";
import { QUERIES, STUBS } from "./system-stand-in.mjs";

export const PLUGIN = resolve(fileURLToPath(new URL("../../", import.meta.url)));
export const INSTALLER = join(PLUGIN, "box", "token-helper", "install.sh");
export const AGENT = "standin-agent";
export const HELPER = "storytree-github-token";
export const COPY = "/opt/storytree-github-token";
export const KEPT = "/var/lib/storytree-github-token";
export const SOCKET = "/run/storytree-github-token/token.sock";
export const UNIT = `/etc/systemd/system/${HELPER}.service`;
const STAND_IN = fileURLToPath(new URL("./system-stand-in.mjs", import.meta.url));

const TOOLS = ["bash", "sh", "env", "dirname", "basename", "readlink", "realpath", "cat", "head", "tail", "cut", "grep", "sed", "awk", "tr", "stat",
  "sort", "wc", "uname", "test"];

const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

export function words(line) {
  const found = [];
  let word = null;
  for (let at = 0; at < line.length; at++) {
    const c = line[at];
    if (c === " " || c === "\t") {
      if (word !== null) found.push(word);
      word = null;
    } else if (c === "'") {
      const end = line.indexOf("'", at + 1);
      assert.ok(end > at, `an unclosed quote in the printed line: ${line}`);
      word = (word ?? "") + line.slice(at + 1, end);
      at = end;
    } else if (c === '"') {
      word ??= "";
      for (at++; at < line.length && line[at] !== '"'; at++) {
        if (line[at] === "\\" && '\\"$`'.includes(line[at + 1])) at++;
        word += line[at];
      }
    } else if (c === "\\") {
      word = (word ?? "") + (line[++at] ?? "");
    } else {
      assert.ok(!"|&;<>()$`".includes(c), `the printed line is not one plain command: ${line}`);
      word = (word ?? "") + c;
    }
  }
  if (word !== null) found.push(word);
  return found;
}

async function tree(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const found = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(path, ...await tree(path));
    else if (entry.isSymbolicLink()) found.push(`${path} -> ${await readlink(path)}`);
    else found.push(`${path} ${(await readFile(path)).toString("base64")}`);
  }
  return found;
}

export async function sandbox(t) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "token-install-")));
  t.after(() => removeTemp(root));
  const [stubs, tools, nodeOnPath, chosen, home, appFiles] = ["stubs", "tools", "node-on-path", "chosen", "home", "app-files"].map((name) => join(root, name));
  for (const folder of [stubs, tools, nodeOnPath, chosen, home, appFiles]) await mkdir(folder);
  for (const name of [...STUBS, ...QUERIES]) {
    await writeFile(join(stubs, name), `#!/bin/bash\nexec ${quoted(process.execPath)} ${quoted(STAND_IN)} ${quoted(root)} ${quoted(name)} "$@"\n`);
    await chmod(join(stubs, name), 0o755);
  }
  for (const name of TOOLS) {
    const real = ["/usr/bin", "/bin"].map((dir) => join(dir, name)).find((path) => existsSync(path));
    if (real) await symlink(real, join(tools, name));
  }
  await symlink(process.execPath, join(nodeOnPath, "node"));
  await symlink(process.execPath, join(chosen, "node"));
  await writeFile(join(appFiles, "automation.json"), JSON.stringify(APP));
  await writeFile(join(appFiles, "automation.pem"), KEYS.privateKey);
  await chmod(join(appFiles, "automation.pem"), 0o600);

  const world = () => JSON.parse(readFileSync(join(root, "world.json"), "utf8"));
  const save = (next) => writeFile(join(root, "world.json"), JSON.stringify(next));
  await save({ agent: AGENT, group: "standin-agents", home, users: [], groups: [], failAt: 0 });

  const run = async (args, { withNode = true, failAt = 0 } = {}) => {
    await save({ ...world(), failAt });
    await rm(join(root, "calls.jsonl"), { force: true });
    const PATH = [stubs, ...(withNode ? [nodeOnPath] : []), tools].join(delimiter);
    const done = spawnSync("/bin/bash", [INSTALLER, ...args], { cwd: root, encoding: "utf8", timeout: 60_000, env: { PATH, HOME: join(root, "home-of-root"), LANG: "C.UTF-8" } });
    const calls = existsSync(join(root, "calls.jsonl")) ? readFileSync(join(root, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, lines: done.stdout.split("\n").filter((line) => line.trim()), calls };
  };

  const chosenNode = join(chosen, "node");
  const installArgs = ["--agents", AGENT, "--app-files", appFiles, "--node", chosenNode];
  const dryRun = async (args = installArgs, options) => {
    const printed = await run(args, options);
    assert.equal(printed.status, 0, `the dry run of ${args.join(" ")}: ${printed.stderr}`);
    assert.ok(printed.lines.length > 0, "the dry run prints its commands");
    return { ...printed, commands: printed.lines.map(words) };
  };
  const apply = async (args = installArgs, options = {}) => {
    const printed = await dryRun(args, options);
    for (const [command] of printed.commands) assert.ok(STUBS.includes(command), `--apply is only tried here when every printed command is a system command looked up on PATH: ${command}`);
    const applied = await run([...args, "--apply"], options);
    return { ...applied, printed: printed.commands };
  };
  const reset = async () => {
    await save({ ...world(), users: [], groups: [] });
    await rm(home, { recursive: true, force: true });
    await mkdir(home);
  };
  const contents = async () => [...await tree(home), ...await tree(appFiles), ...(await readdir(root)).filter((name) => name !== "calls.jsonl").sort()];

  return { root, home, appFiles, chosenNode, installArgs, run, dryRun, apply, reset, contents };
}

function parsed(command) {
  let words = command, invoker = "root";
  if (words[0] === "runuser" || words[0] === "sudo" || words[0] === "setpriv") {
    const user = words.findIndex((word) => word === "-u" || word === "--user" || word === "--reuid");
    assert.ok(user > 0, `no user named in: ${command.join(" ")}`);
    invoker = words[user + 1];
    const dashes = words.indexOf("--");
    words = words.slice(dashes > 0 ? dashes + 1 : user + 2);
  }
  const [name, ...rest] = words;
  const options = {}, flags = new Set(), operands = [];
  const long = { "--mode": "m", "--owner": "o", "--group": "g", "--target-directory": "t" };
  const valued = { install: "mogt", cp: "t", mkdir: "m", mv: "t" }[name] ?? "";
  for (let at = 0; at < rest.length; at++) {
    const word = rest[at];
    if (word === "--") continue;
    if (word.startsWith("--")) {
      const [flag, value] = word.split(/=(.*)/s);
      if (long[flag]) options[long[flag]] = value ?? rest[++at];
      else flags.add(flag);
    } else if (word.startsWith("-") && word.length > 1) {
      for (let letter = 1; letter < word.length; letter++) {
        if (valued.includes(word[letter])) {
          options[word[letter]] = word.slice(letter + 1) || rest[++at];
          break;
        }
        flags.add(word[letter]);
      }
    } else operands.push(word);
  }
  return { name, invoker, options, flags, operands };
}

const octal = (mode) => {
  assert.match(mode, /^[0-7]{3,4}$/, "a mode is given in octal");
  return Number.parseInt(mode, 8);
};
export const trimmed = (path) => {
  let end = path.length;
  while (end > 1 && path[end - 1] === "/") end--;
  return path.slice(0, end);
};
export const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);

export function installed(commands, box) {
  const entries = new Map();
  const real = (path) => existsSync(resolve(box.root, path)) ? realpathSync(resolve(box.root, path)) : undefined;
  const directory = (path, invoker, { owner = invoker, mode = 0o755 } = {}) => {
    for (let above = dirname(path); within(above, box.home) && above !== box.home; above = dirname(above)) {
      if (!entries.has(above)) entries.set(above, { folder: true, owner: invoker, mode: 0o755 });
    }
    if (!entries.has(path)) entries.set(path, { folder: true, owner, mode });
    else Object.assign(entries.get(path), { owner, mode });
  };
  commands.forEach((command, at) => {
    const { name, invoker, options, flags, operands } = parsed(command);
    const owner = options.o?.split(":")[0] ?? invoker;
    const mode = options.m === undefined ? undefined : octal(options.m);
    if (name === "mkdir" || (name === "install" && (flags.has("d") || flags.has("--directory")))) {
      for (const path of operands.map(trimmed)) directory(path, invoker, { owner, mode: mode ?? 0o755 });
    } else if (name === "install" || name === "cp") {
      const sources = options.t === undefined ? operands.slice(0, -1) : operands;
      const last = options.t ?? operands.at(-1);
      const intoFolder = options.t !== undefined || sources.length > 1 || last.endsWith("/") || entries.get(trimmed(last))?.folder || [COPY, KEPT, dirname(UNIT)].includes(last);
      for (const source of sources) {
        const path = intoFolder ? join(trimmed(last), basename(source)) : last;
        const fallback = name === "install" ? 0o755 : (path.endsWith("automation.pem") ? 0o600 : 0o644);
        entries.set(path, { source: real(source), owner, mode: mode ?? fallback, at });
      }
    } else if (name === "chmod" || name === "chown") {
      const [value, ...targets] = operands;
      const change = name === "chmod" ? { mode: octal(value) } : { owner: value.split(":")[0] };
      for (const target of targets.map(trimmed)) {
        for (const [path, entry] of entries) if (path === target || ((flags.has("R") || flags.has("--recursive")) && within(path, target))) Object.assign(entry, change);
      }
    }
  });
  return entries;
}

export function copiedFiles(commands, box) {
  return [...installed(commands, box)].filter(([path, entry]) => within(path, COPY) && !entry.folder);
}
