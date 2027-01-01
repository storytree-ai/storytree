import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const FOLDER = resolve(fileURLToPath(new URL("../", import.meta.url)));
export const PLUGIN = resolve(FOLDER, "..", "..");
export const INSTALLER = join(FOLDER, "install.sh");
export const EXPORTER = join(FOLDER, "library-backup-status.mjs");
export const LAUNCHER = join(FOLDER, "storytree-agent");
export const OWNER = "mickh";
export const POOL_USER = "storytree-agents";
export const PRIVATE_KEY = "synthetic-private-key-40-not-a-real-key";
export const PUBLIC_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGZpeHR1cmUtc3ludGhldGljLWtleS00MA synthetic-comment-40";
const PUBLIC_KEY_ID = PUBLIC_KEY.split(/\s+/).slice(0, 2).join(" ");
const DEPLOY_KEYS = [
  ["github.com-storytree", "storytree-ai/storytree", "storytree_deploy"],
  ["github.com-factory", "HuaMick/storytree-factory", "factory_deploy"],
  ["github.com-website", "storytree-ai/storytree-website", "website_deploy"],
  ["github.com-docflow", "storytree-ai/docflow", "docflow_deploy"],
  ["github.com-little-forest", "storytree-ai/little-forest", "little_forest_deploy"],
  ["github.com-storytree-bench-slopcode", "storytree-ai/storytree-bench-slopcode", "storytree-bench-slopcode_deploy"]
];

export const OWNER_SECRET = "synthetic-owner-credential-40-not-a-real-secret";
export const NEW_CLAUDE_TOKEN = "synthetic-new-claude-token-40-not-a-real-token";
export const COMMANDS = ["useradd", "groupadd", "usermod", "userdel", "groupdel", "loginctl", "systemctl", "runuser", "sudo", "install", "mkdir", "chmod", "chown", "chgrp", "ln", "cp", "mv", "rm", "ssh-keygen", "git", "gh", "pnpm", "psql", "docker", "dockerd-rootless-setuptool.sh", "newuidmap", "newgidmap", "node", "claude", "helper-installer"];
const FIXTURE = fileURLToPath(import.meta.url);
const IDS = { root: 0, [OWNER]: 42000, [POOL_USER]: 42001, "storytree-github-token": 42002 };

async function removeFixture(root) {
  const { removeTemp } = await import("@storytree/test-waits");
  await removeTemp(root);
}

function loadWorld(root) {
  return JSON.parse(readFileSync(join(root, "world.json"), "utf8"));
}

function saveWorld(root, world) {
  writeFileSync(join(root, "world.json"), JSON.stringify(world));
}

function record(root, entry) {
  appendFileSync(join(root, "calls.jsonl"), `${JSON.stringify(entry)}\n`);
}

function callCount(root) {
  const file = join(root, "calls.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
}

function inside(root, path) {
  const absolute = resolve(path);
  return absolute === root || absolute.startsWith(`${root}${sep}`);
}

function sandboxPath(root, path) {
  if (path === "/usr/local/bin/storytree-agent") return join(root, "installed-storytree-agent");
  if (path === "/opt/storytree-agents" || path.startsWith("/opt/storytree-agents/")) return join(root, "fixed-runtime", path.slice("/opt/storytree-agents".length));
  return path;
}

function repositorySpec(repo) {
  return DEPLOY_KEYS.find(([, name]) => name === repo);
}

function operands(args, valued = "") {
  const options = {};
  const paths = [];
  for (let at = 0; at < args.length; at++) {
    const word = args[at];
    if (word === "--") paths.push(...args.slice(at + 1));
    else if (!word.startsWith("-")) paths.push(word);
    else if (valued.includes(word[1]) && word.length === 2) options[word[1]] = args[++at];
  }
  return { options, paths };
}

function makeDirectory(root, path, mode) {
  path = sandboxPath(root, path);
  if (!inside(root, path)) return;
  mkdirSync(path, { recursive: true });
  if (mode) chmodSync(path, Number.parseInt(mode, 8));
}

function copyEntry(root, source, destination, mode) {
  destination = sandboxPath(root, destination);
  if (!inside(root, destination)) return;
  if (!existsSync(source)) throw new Error(`stand-in source is missing: ${source}`);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true });
  if (mode) chmodSync(destination, Number.parseInt(mode, 8));
}

function installEffect(root, args) {
  const { options, paths } = operands(args, "mogt");
  if (args.includes("-d")) {
    for (const path of paths) makeDirectory(root, path, options.m);
    return;
  }
  const destination = paths.at(-1);
  const sources = paths.slice(0, -1);
  for (const source of sources) {
    const target = options.t ? join(options.t, basename(source)) : destination;
    copyEntry(root, source, target, options.m);
  }
}

function gitEffect(root, args, world) {
  if (args[0] !== "clone") return 0;
  const destination = args.at(-1);
  const match = /^git@([^:]+):(.+)\.git$/.exec(args.at(-2));
  const repo = match?.[2];
  if (world.clonesFail || (world.requireRegisteredKeys && match && world.registeredKeys[repo] !== PUBLIC_KEY_ID)) return 1;
  if (inside(root, destination)) {
    mkdirSync(join(destination, ".git"), { recursive: true });
    if (world.lockfile) writeFileSync(join(destination, "pnpm-lock.yaml"), world.lockfile);
  }
  return 0;
}

function ghEffect(root, args, world) {
  if (args[0] !== "repo" || args[1] !== "deploy-key") return 0;
  const repo = args[args.indexOf("--repo") + 1];
  if (args[2] === "list") {
    const key = world.registeredKeys[repo];
    console.log(JSON.stringify(key ? [{ key }] : []));
    return 0;
  }
  if (args[2] !== "add") return 0;
  if (world.uploadFails) return 1;
  const key = readFileSync(args[3], "utf8").trim().split(/\s+/).slice(0, 2).join(" ");
  world.registeredKeys[repo] = key;
  saveWorld(root, world);
  return 0;
}

function keyEffect(root, args) {
  const at = args.indexOf("-f");
  if (at < 0) return 0;
  const base = args[at + 1];
  if (existsSync(base)) return 1;
  if (inside(root, base)) {
    mkdirSync(dirname(base), { recursive: true });
    writeFileSync(base, PRIVATE_KEY, { mode: 0o600 });
    writeFileSync(`${base}.pub`, PUBLIC_KEY, { mode: 0o644 });
  }
  return 0;
}

function redacted(input) {
  return input.replace(/(PASSWORD\s+)'[^']*'/gi, "$1'<synthetic-password-redacted>'")
    .replaceAll(OWNER_SECRET, "<synthetic-owner-secret-redacted>")
    .replaceAll(NEW_CLAUDE_TOKEN, "<synthetic-claude-token-redacted>")
    .replaceAll(PRIVATE_KEY, "<synthetic-private-key-redacted>")
    .replaceAll(PUBLIC_KEY, "<synthetic-public-key-redacted>");
}

function readInput() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function runAs(root, name, args, world) {
  const userAt = args.findIndex((word) => word === "-u" || word === "--user");
  const user = userAt >= 0 ? args[userAt + 1] : POOL_USER;
  const separator = args.indexOf("--");
  if (separator < 0 || separator === args.length - 1) return 0;
  let inner = args.slice(separator + 1);
  const extra = {};
  if (inner[0] === "env") {
    inner = inner.slice(1);
    while (inner[0]?.includes("=")) {
      const [key, value] = inner.shift().split(/=(.*)/s);
      extra[key] = value;
    }
  }
  if (!inner.length) return 0;
  const home = user === world.poolUser ? world.poolHome : world.ownerHome;
  const done = spawnSync(inner[0], inner.slice(1), {
    cwd: process.cwd(),
    env: { ...process.env, ...extra, HOME: home, USER: user, LOGNAME: user, STORYTREE_TEST_RUNUSER: user },
    input: readInput(),
    encoding: "utf8",
    timeout: 10_000
  });
  if (done.stdout) process.stdout.write(done.stdout);
  if (done.stderr) process.stderr.write(done.stderr);
  return done.status ?? 1;
}

function standIn(root, name, args, command = name) {
  const world = loadWorld(root);
  if (name === "getent") {
    const [kind, user] = args;
    const known = user === "root" || user === OWNER || world.users.includes(user);
    if (!known) return 2;
    if (kind === "passwd") console.log(`${user}:x:${IDS[user] ?? 42001}:42001::${user === world.poolUser ? world.poolHome : world.ownerHome}:/bin/bash`);
    else console.log(`${user}:x:42001:`);
    return 0;
  }
  if (name === "id") {
    const user = args.at(-1)?.startsWith("-") || args.length === 0 ? process.env.STORYTREE_TEST_RUNUSER : args.at(-1);
    const uid = user ? IDS[user] ?? 42001 : Number(process.env.STORYTREE_TEST_UID ?? 0);
    if (user && !world.users.includes(user)) return 1;
    if (args.includes("-u") || args.length === 0) console.log(uid);
    else if (args.includes("-n")) console.log(user ?? "root");
    else console.log(`uid=${uid}(${user ?? "root"}) gid=42001 groups=42001`);
    return 0;
  }
  if (name === "node" && args.includes("--version")) {
    console.log(process.env.STORYTREE_TEST_NODE_VERSION ?? "v24.24.0");
    return 0;
  }
  const stdin = name === "psql" ? readInput() : "";
  record(root, {
    words: [command, ...args],
    stdin: redacted(stdin),
    cwd: process.cwd(),
    runAs: process.env.STORYTREE_TEST_RUNUSER ?? "root",
    environment: {
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      DOCKER_HOST: process.env.DOCKER_HOST,
      DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
      GH_CONFIG_DIR: process.env.GH_CONFIG_DIR
    }
  });
  if (callCount(root) === world.failAt) {
    console.error(`synthetic failure at ${name}`);
    return 74;
  }
  if (name === "node" && command !== "node") {
    const done = spawnSync(process.execPath, args, { cwd: process.cwd(), env: process.env, stdio: "inherit" });
    return done.status ?? 1;
  }
  if (name === "useradd" || name === "groupadd") {
    const user = args.at(-1);
    if (!world.users.includes(user)) world.users.push(user);
    saveWorld(root, world);
    return 0;
  }
  if (name === "loginctl" && args.includes("enable-linger")) {
    world.linger = true;
    saveWorld(root, world);
    return 0;
  }
  if (name === "loginctl" && args[0] === "show-user") {
    if (world.lingerError) {
      console.error(world.lingerError);
      return 1;
    }
    if (args[1] === world.poolUser && world.users.includes(world.poolUser) && !world.linger) {
      console.error(`Failed to get user: User ID ${IDS[POOL_USER]} is not logged in or lingering`);
      return 1;
    }
    console.log(`Linger=${world.linger ? "yes" : "no"}`);
    return 0;
  }
  if (name === "pnpm" && args.includes("--version")) {
    console.log("10.34.7");
    return 0;
  }
  if (name === "helper-installer" && args.includes("--apply")) {
    const helperUnit = join(world.systemdDir, "storytree-github-token.service");
    if (args.includes("--undo")) {
      rmSync(helperUnit, { force: true });
      rmSync(world.helperCopy, { recursive: true, force: true });
    } else {
      mkdirSync(world.systemdDir, { recursive: true });
      writeFileSync(helperUnit, "synthetic token helper unit");
      mkdirSync(world.helperCopy, { recursive: true });
      writeFileSync(join(world.helperCopy, "install.json"), "synthetic fixed helper copy");
    }
    return 0;
  }
  if (name === "claude") {
    if (process.env.STORYTREE_POOL_USER_REPORT) {
      writeFileSync(process.env.STORYTREE_POOL_USER_REPORT, JSON.stringify({
        args,
        uid: IDS[process.env.STORYTREE_TEST_RUNUSER] ?? IDS.root,
        callerUid: Number(process.env.STORYTREE_TEST_UID ?? 0),
        user: process.env.STORYTREE_TEST_RUNUSER ?? "root",
        home: process.env.HOME,
        runtime: process.env.XDG_RUNTIME_DIR,
        cwd: process.cwd(),
        path: process.env.PATH
      }));
    }
    return Number(process.env.STORYTREE_TEST_CLAUDE_EXIT ?? 0);
  }
  if (name === "runuser" || name === "sudo") return runAs(root, name, args, world);
  if (name === "install") {
    installEffect(root, args);
    return 0;
  }
  if (name === "mkdir") {
    const { options, paths } = operands(args, "m");
    for (const path of paths) makeDirectory(root, path, options.m);
    return 0;
  }
  if (name === "cp") {
    const { paths } = operands(args);
    const destination = paths.at(-1);
    for (const source of paths.slice(0, -1)) copyEntry(root, source, destination);
    return 0;
  }
  if (name === "mv") {
    const [source, destination] = args.filter((word) => !word.startsWith("-"));
    if (inside(root, destination)) renameSync(source, destination);
    return 0;
  }
  if (name === "rm") {
    for (const path of args.filter((word) => !word.startsWith("-"))) if (inside(root, path)) rmSync(path, { recursive: true, force: true });
    return 0;
  }
  if (name === "ln") {
    const paths = args.filter((word) => !word.startsWith("-"));
    const [target, link] = paths.slice(-2);
    if (link && inside(root, link)) {
      if (args.includes("-f")) rmSync(link, { force: true });
      symlinkSync(target, link);
    }
    return 0;
  }
  if (name === "chmod") {
    const mode = args.find((word) => /^[0-7]{3,4}$/.test(word));
    for (const path of args.filter((word) => !word.startsWith("-") && word !== mode)) if (inside(root, path)) chmodSync(path, Number.parseInt(mode ?? "700", 8));
    return 0;
  }
  if (name === "git") return gitEffect(root, args, world);
  if (name === "gh") return ghEffect(root, args, world);
  if (name === "ssh-keygen") return keyEffect(root, args);
  return 0;
}

function repositoryInstaller(root, omitted) {
  if (!omitted) return INSTALLER;
  const checkout = resolve(PLUGIN, "..", "..", "..");
  const replica = join(root, "replica");
  const installer = join(replica, "factory", "plugins", "micks-agent-runner", "box", "pool-user", "install.sh");
  const files = [
    "factory/plugins/micks-agent-runner/box/pool-user/install.sh",
    "factory/plugins/micks-agent-runner/box/token-helper/install.sh",
    "factory/plugins/micks-agent-runner/box/agent-pool.json",
    "factory/plugins/micks-agent-runner/box/run-lane.sh",
    "factory/plugins/micks-agent-runner/box/ssh-retry.sh",
    "packages/repo-checks/box/factory-health.service",
    "packages/repo-checks/box/factory-health.timer",
    "factory/plugins/session-manager/box/session-manager.service",
    "factory/plugins/session-manager/box/session-manager.timer",
    "factory/plugins/experiments/box/bench-sweep.service",
    "factory/plugins/experiments/box/bench-sweep.timer",
    "factory/plugins/micks-agent-runner/box/pool-user/library-backup-status.mjs",
    "factory/plugins/micks-agent-runner/box/pool-user/study-role.mjs",
    "packages/file-replacement/package.json",
    "packages/file-replacement/src/index.ts",
    "packages/file-replacement/src/rename-into-place.ts",
    "factory/plugins/micks-agent-runner/box/pool-user/storytree-library-backup-status.service",
    "factory/plugins/micks-agent-runner/box/pool-user/storytree-library-backup-status.timer",
    "factory/plugins/micks-agent-runner/box/pool-user/storytree-agent"
  ];
  for (const file of files) {
    if (file === omitted) continue;
    const destination = join(replica, file);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(checkout, file), destination);
  }
  return installer;
}

async function snapshot(folders) {
  const entries = [];
  const visit = async (path) => {
    if (!existsSync(path)) return;
    const stat = statSync(path);
    if (stat.isSymbolicLink()) entries.push(`${path} -> ${readlinkSync(path)}`);
    else if (stat.isDirectory()) {
      entries.push(`${path} ${stat.mode.toString(8)}`);
      for (const name of readdirSync(path).sort()) await visit(join(path, name));
    } else entries.push(`${path} ${stat.mode.toString(8)} ${readFileSync(path).toString("base64")}`);
  };
  for (const folder of folders) await visit(folder);
  return entries.sort();
}

export async function sandbox(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "pool-user-40-"));
  t.after(() => removeFixture(root));
  const poolUser = options.poolUser ?? POOL_USER;
  const paths = Object.fromEntries(["ownerHome", "poolHome", "appFiles", "nodeDir", "backupSource", "exportDest", "systemdDir", "bin"].map((name) => [name, join(root, name)]));
  for (const [name, folder] of Object.entries(paths)) {
    if (!(name === "backupSource" && options.missingBackupSource)) mkdirSync(folder, { recursive: true });
  }
  const { ownerHome, poolHome, appFiles, nodeDir, backupSource, exportDest, systemdDir, bin } = paths;
  const helperCopy = join(root, "helperCopy");
  const stateFolders = [ownerHome, poolHome, appFiles, nodeDir, backupSource, exportDest, systemdDir, helperCopy];
  const claude = join(root, "claude");
  await writeFile(join(nodeDir, "node"), `#!${process.execPath}\nconst fixture = await import(${JSON.stringify(pathToFileURL(FIXTURE))});\nprocess.exitCode = fixture.standInEntry(${JSON.stringify(root)}, "node", process.argv.slice(2), ${JSON.stringify(join(nodeDir, "node"))});\n`);
  await chmod(join(nodeDir, "node"), 0o755);
  if (!options.missingPnpm) await writeFile(join(nodeDir, "pnpm"), "synthetic pnpm launcher");
  await writeFile(claude, "synthetic claude launcher");
  await chmod(claude, 0o755);
  if (options.missingApp !== "json") await writeFile(join(appFiles, "automation.json"), JSON.stringify({ appId: "4040", installationId: "404040", name: "synthetic-automation" }));
  if (options.missingApp !== "pem") await writeFile(join(appFiles, "automation.pem"), PRIVATE_KEY, { mode: 0o600 });
  await mkdir(join(ownerHome, ".storytree"), { recursive: true });
  await writeFile(join(ownerHome, ".storytree", "secrets.json"), JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: OWNER_SECRET }));
  await mkdir(join(ownerHome, ".config", "gcloud"), { recursive: true });
  await writeFile(join(ownerHome, ".config", "gcloud", "application_default_credentials.json"), OWNER_SECRET);
  if (options.discover) {
    const defaultApp = join(ownerHome, ".storytree", "github-app");
    mkdirSync(defaultApp, { recursive: true });
    cpSync(join(appFiles, "automation.json"), join(defaultApp, "automation.json"));
    cpSync(join(appFiles, "automation.pem"), join(defaultApp, "automation.pem"));
  }
  if (options.runtimeLayout) {
    for (const folder of ["lib", "include", "share"]) {
      mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(join(root, folder, "synthetic-runtime-file"), folder);
    }
  }
  const world = {
    users: [OWNER, "root", ...(options.poolExists ? [poolUser] : [])],
    poolUser,
    ownerHome,
    poolHome,
    backupSource,
    exportDest,
    systemdDir,
    helperCopy,
    clonesFail: options.clonesFail ?? false,
    requireRegisteredKeys: options.requireRegisteredKeys ?? false,
    registeredKeys: Object.fromEntries(options.registeredKeys ? DEPLOY_KEYS.map(([, repo]) => [repo, options.registeredKeys === "wrong" ? "ssh-ed25519 c3ludGhldGljLXdyb25nLWtleQ" : PUBLIC_KEY_ID]) : []),
    uploadFails: options.uploadFails ?? false,
    lockfile: options.lockfile ?? "",
    linger: options.linger ?? false,
    lingerError: options.lingerError ?? "",
    failAt: 0
  };
  saveWorld(root, world);
  for (const name of [...COMMANDS, "getent", "id"]) {
    if (name === "docker" && options.missingDocker) continue;
    const command = name === "helper-installer" ? join(bin, name) : name;
    const script = `const fixture = await import(${JSON.stringify(pathToFileURL(FIXTURE))}); process.exitCode = fixture.standInEntry(${JSON.stringify(root)}, ${JSON.stringify(name)}, process.argv.slice(${name.endsWith(".sh") ? 1 : 2}), ${JSON.stringify(command)});`;
    const executable = name.endsWith(".sh") ? `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} --input-type=module -e ${JSON.stringify(script)} -- "$@"\n` : `#!${process.execPath}\n${script}`;
    await writeFile(join(bin, name), executable);
    if (!(name === "helper-installer" && options.helperNonExecutable)) await chmod(join(bin, name), 0o755);
  }
  for (const name of ["sh", "cat", "cut", "dirname", "openssl", "sha256sum"]) {
    if (name === options.missingCommand) continue;
    symlinkSync(`/usr/bin/${name}`, join(bin, name));
  }
  const args = options.discover
    ? ["--owner", OWNER, "--pool-user", poolUser]
    : ["--owner", OWNER, "--pool-user", poolUser, "--node-dir", nodeDir, "--claude", claude, "--app-files", appFiles];
  const installer = repositoryInstaller(root, options.missingRepository);
  const run = async (extra = [], settings = {}) => {
    saveWorld(root, { ...loadWorld(root), failAt: settings.failAt ?? 0 });
    rmSync(join(root, "calls.jsonl"), { force: true });
    const done = spawnSync("/bin/bash", [installer, ...args, ...extra], {
      cwd: root,
      env: {
        PATH: settings.pathOnly ? bin : [bin, "/usr/bin", "/bin"].join(delimiter),
        HOME: ownerHome,
        SUDO_USER: OWNER,
        STORYTREE_TEST_UID: String(settings.uid ?? 0),
        STORYTREE_LIBRARY_BACKUPS: backupSource,
        STORYTREE_LIBRARY_BACKUP_RECEIPTS: exportDest,
        STORYTREE_POOL_USER_SYSTEMD_DIR: systemdDir,
        STORYTREE_POOL_USER_HELPER_COPY: helperCopy,
        STORYTREE_POOL_USER_REPORT: settings.report,
        ...(settings.realHelper ? {} : { STORYTREE_POOL_USER_HELPER_INSTALLER: join(bin, "helper-installer") }),
        ...settings.env
      },
      encoding: "utf8",
      input: settings.input ?? "",
      timeout: 15_000
    });
    const callFile = join(root, "calls.jsonl");
    const calls = existsSync(callFile) ? readFileSync(callFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    return { status: done.status, signal: done.signal, stdout: done.stdout, stderr: done.stderr, error: done.error, calls };
  };
  const dry = async (extra = [], settings = {}) => {
    const before = await snapshot(stateFolders);
    const done = await run(extra, settings);
    const after = await snapshot(stateFolders);
    return { ...done, unchanged: JSON.stringify(before) === JSON.stringify(after) };
  };
  return { root, ...paths, helperCopy, claude, poolUser, installedLauncher: join(root, "installed-storytree-agent"), helperInstaller: join(bin, "helper-installer"), args, run, dry, world: () => loadWorld(root), snapshot: () => snapshot(stateFolders), callsFile: join(root, "calls.jsonl") };
}

export async function backupFixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "backup-receipts-40-"));
  t.after(() => removeFixture(root));
  const source = join(root, "source");
  const destination = join(root, "destination");
  await mkdir(source);
  if (options.destination !== false) await mkdir(destination);
  const id = (day, sequence) => `202701${String(day).padStart(2, "0")}T01020300${sequence}Z-${"deadbeef"}`;
  const receipt = async (folder, { uploaded = true, activity = true } = {}) => {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "manifest.json"), JSON.stringify({ databases: [{ name: activity ? "storytree-activity" : "storytree" }], byteCount: 40 }));
    if (uploaded) await writeFile(join(folder, "uploaded.json"), JSON.stringify({ at: "2027-01-01T01:02:03.004Z" }));
    await writeFile(join(folder, "activity.dump"), OWNER_SECRET);
  };
  const run = (sourceArgs = [source, destination]) => spawnSync(process.execPath, [EXPORTER, ...sourceArgs], { encoding: "utf8", timeout: 10_000 });
  return { root, source, destination, id, receipt, run };
}

export async function launcherFixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), "storytree-agent-40-"));
  t.after(() => removeFixture(root));
  const poolUser = options.poolUser ?? POOL_USER;
  const poolHome = join(root, "pool-home");
  const checkout = join(poolHome, "code", "storytree03");
  const bin = join(root, "bin");
  const runtime = join(root, "fixed-root", "opt", "storytree-agents");
  const engine = join(runtime, "claude");
  const launcher = join(root, "storytree-agent");
  const report = join(root, "claude-report.json");
  mkdirSync(checkout, { recursive: true });
  mkdirSync(bin);
  mkdirSync(runtime, { recursive: true });
  saveWorld(root, { users: options.unknownUser ? [OWNER] : [OWNER, poolUser], poolUser, ownerHome: join(root, "owner"), poolHome, linger: true, failAt: 0 });
  await writeFile(launcher, (options.script ?? readFileSync(LAUNCHER, "utf8")).replaceAll("/opt/storytree-agents", runtime), { mode: 0o755 });
  for (const name of ["runuser", "claude", "id"]) {
    await writeFile(join(bin, name), `#!${process.execPath}\nconst fixture = await import(${JSON.stringify(pathToFileURL(FIXTURE))});\nprocess.exitCode = fixture.standInEntry(${JSON.stringify(root)}, ${JSON.stringify(name)}, process.argv.slice(2));\n`);
    await chmod(join(bin, name), 0o755);
  }
  if (options.engine !== false) {
    await writeFile(engine, `#!${process.execPath}\nconst fixture = await import(${JSON.stringify(pathToFileURL(FIXTURE))});\nprocess.exitCode = fixture.standInEntry(${JSON.stringify(root)}, "claude", process.argv.slice(2), ${JSON.stringify(engine)});\n`);
    await chmod(engine, 0o755);
  }
  const run = (args = [], settings = {}) => spawnSync("/bin/bash", [launcher, ...args], {
    cwd: root,
    env: { PATH: [bin, "/usr/bin", "/bin"].join(delimiter), HOME: join(root, "owner"), SUDO_USER: OWNER, STORYTREE_TEST_UID: String(settings.uid ?? 0), STORYTREE_POOL_USER_REPORT: report, ...settings.env },
    encoding: "utf8",
    timeout: 10_000
  });
  return { root, poolHome, checkout, bin, runtime, engine, report, poolUser, run };
}

export function standInEntry(root, name, args, command = name) {
  try {
    return standIn(root, name, args, command);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 75;
  }
}
