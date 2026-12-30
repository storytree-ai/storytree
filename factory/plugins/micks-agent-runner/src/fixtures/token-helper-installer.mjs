import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { APP, KEYS } from "./github-app.mjs";
import { STUBS } from "./system-stand-in.mjs";

export const PLUGIN = resolve(fileURLToPath(new URL("../../", import.meta.url)));
export const INSTALLER = join(PLUGIN, "box", "token-helper", "install.sh");
export const AGENT = "standin-agent";
export const HELPER = "storytree-github-token";
export const COPY = "/opt/storytree-github-token";
export const KEPT = "/var/lib/storytree-github-token";
export const SOCKET = "/run/storytree-github-token/token.sock";
export const UNIT = `/etc/systemd/system/${HELPER}.service`;
const STAND_IN = fileURLToPath(new URL("./system-stand-in.mjs", import.meta.url));

const TOOLS = ["dirname", "readlink"];

async function tree(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const found = [];
  for (const entry of entries) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(path, ...await tree(path));
    else if (entry.isSymbolicLink()) found.push(`${path} -> ${await readlink(path)}`);
    else found.push(`${path} ${(await readFile(path)).toString("base64")}`);
  }
  return found;
}

export async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "token-install-"));
  t.after(() => removeTemp(root));
  const [stubs, tools, nodeOnPath, chosen, home, appFiles] = ["stubs", "tools", "node-on-path", "chosen", "home", "app-files"].map((name) => join(root, name));
  for (const folder of [stubs, tools, nodeOnPath, chosen, home, appFiles]) await mkdir(folder);
  for (const name of [...STUBS, "getent"]) {
    await writeFile(join(stubs, name), `#!/bin/bash\nexec '${process.execPath}' '${STAND_IN}' '${root}' '${name}' "$@"\n`);
    await chmod(join(stubs, name), 0o755);
  }
  for (const name of TOOLS) await symlink(join("/usr/bin", name), join(tools, name));
  await symlink(process.execPath, join(nodeOnPath, "node"));
  await symlink(process.execPath, join(chosen, "node"));
  await writeFile(join(appFiles, "automation.json"), JSON.stringify(APP));
  await writeFile(join(appFiles, "automation.pem"), KEYS.privateKey);

  const world = () => JSON.parse(readFileSync(join(root, "world.json"), "utf8"));
  const save = (next) => writeFile(join(root, "world.json"), JSON.stringify(next));
  await save({ agent: AGENT, home, users: [], failAt: 0 });

  const run = async (args, { withNode = true, failAt = 0 } = {}) => {
    await save({ ...world(), failAt });
    await rm(join(root, "calls.jsonl"), { force: true });
    const PATH = [stubs, ...(withNode ? [nodeOnPath] : []), tools].join(delimiter);
    const done = spawnSync("/bin/bash", [INSTALLER, ...args], { cwd: root, encoding: "utf8", timeout: 10_000, env: { PATH } });
    const calls = existsSync(join(root, "calls.jsonl")) ? readFileSync(join(root, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, lines: done.stdout.split("\n").filter(Boolean), calls };
  };

  const chosenNode = join(chosen, "node");
  const installArgs = ["--agents", AGENT, "--app-files", appFiles, "--node", chosenNode];
  const dryRun = async (args = installArgs, options) => {
    const printed = await run(args, options);
    assert.equal(printed.status, 0, `the dry run of ${args.join(" ")}: ${printed.stderr}`);
    return { ...printed, commands: printed.lines.map((line) => line.split(" ")) };
  };
  const apply = async (args = installArgs, options) => {
    const printed = await dryRun(args, options);
    for (const [command] of printed.commands) assert.ok(STUBS.includes(command), `--apply is only tried here when every printed command is a system command looked up on PATH: ${command}`);
    const applied = await run([...args, "--apply"], options);
    return { ...applied, printed: printed.commands };
  };
  const reset = () => save({ ...world(), users: [] });
  const contents = async () => [...await tree(home), ...await tree(appFiles)];

  return { root, home, appFiles, chosenNode, installArgs, run, dryRun, apply, reset, contents };
}

function parsed(command) {
  const invoker = command[0] === "runuser" ? command[command.indexOf("-u") + 1] : "root";
  const [name, ...rest] = command.slice(command.indexOf("--") + 1);
  const options = {}, operands = [];
  const valued = { install: "mogt", mkdir: "m" }[name] ?? "";
  for (let at = 0; at < rest.length; at++) {
    const word = rest[at];
    if (!word.startsWith("-")) operands.push(word);
    else if (valued.includes(word[1])) options[word[1]] = rest[++at];
  }
  return { name, invoker, options, operands, folders: name === "mkdir" || rest.includes("-d") };
}

export const within = (path, folder) => path === folder || path.startsWith(`${folder}/`);

export function installed(commands, box) {
  const entries = new Map();
  commands.forEach((command, at) => {
    const { name, invoker, options, operands, folders } = parsed(command);
    const owner = options.o ?? invoker;
    const mode = Number.parseInt(options.m, 8);
    if (folders) {
      for (const path of operands) {
        for (let above = dirname(path); above.startsWith(`${box.home}/`); above = dirname(above)) entries.set(above, { folder: true, owner: invoker });
        entries.set(path, { folder: true, owner, mode, made: at });
      }
    } else if (name === "install") {
      for (const source of options.t ? operands : operands.slice(0, -1)) {
        const path = options.t ? join(options.t, basename(source)) : operands.at(-1);
        entries.set(path, { source: realpathSync(source), owner, mode, at });
      }
    }
  });
  return entries;
}

export function copiedFiles(commands, box) {
  return [...installed(commands, box)].filter(([path, entry]) => within(path, COPY) && !entry.folder);
}
