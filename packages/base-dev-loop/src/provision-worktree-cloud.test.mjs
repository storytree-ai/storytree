import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import * as provisionWorktree from "./provision-worktree.mjs";
import { cloudMain, cloudNode, connectCloud, hookOutput, installEnvironment, installedNodes, pinnedNode, pnpmInstall, serve } from "./provision-worktree.mjs";
import { git, repoPair, run, script, worktree } from "./testing/provision-worktree-fixtures.mjs";

function cloud(t) {
  const root = mkdtempSync(path.join(tmpdir(), "cloud-root-"));
  const home = mkdtempSync(path.join(tmpdir(), "cloud-home-"));
  t.after(async () => {
    await removeTemp(root);
    await removeTemp(home);
  });
  writeFileSync(path.join(root, ".storytree.json"), JSON.stringify({ project: "storytree" }));
  const calls = [];
  const run = (args) => {
    calls.push(args);
    return { ok: true, code: 0 };
  };
  return { root, home, calls, run };
}

const CLOUD = { CLAUDE_CODE_REMOTE: "true", CF_ACCESS_CLIENT_ID: "id" };

test("3.6 pnpm install skips onnxruntime's download in every environment, unless the environment names its own choice", () => {
  assert.equal(installEnvironment({ ...CLOUD }).ONNXRUNTIME_NODE_INSTALL, "skip");
  assert.equal(installEnvironment({ PATH: "/bin" }).ONNXRUNTIME_NODE_INSTALL, "skip");
  assert.equal(installEnvironment({ ...CLOUD, ONNXRUNTIME_NODE_INSTALL: "force" }).ONNXRUNTIME_NODE_INSTALL, "force");
  assert.equal(installEnvironment({ PATH: "/bin", ONNXRUNTIME_NODE_INSTALL: "force" }).ONNXRUNTIME_NODE_INSTALL, "force");
});

test("3.2 the install is pnpm's, from the lockfile unchanged, falling back to corepack's pnpm where pnpm is not on PATH", () => {
  for (const platform of ["linux", "win32"]) {
    const ran = [];
    const spawn = (command, args, options) => {
      const line = Array.isArray(args) ? [command, ...args].join(" ") : command;
      ran.push(line);
      if (platform === "win32") assert.equal(args.shell, true);
      return line.startsWith("pnpm") ? { error: { code: "ENOENT" }, status: null } : { status: 0 };
    };
    assert.deepEqual(pnpmInstall("/repo", { spawn, platform }), { ok: true, code: 0 });
    assert.deepEqual(ran, ["pnpm install --frozen-lockfile", "corepack pnpm install --frozen-lockfile"], platform);
  }
});

const DEFAULT_ADDRESS = "wss://storytree_library@library.storytree.dev/postgres";

test("3.6 a fresh cloud container is given the library's HTTPS address and approves its checkout, once", (t) => {
  const { root, home, calls, run } = cloud(t);
  connectCloud({ root, home, env: { ...CLOUD }, run });
  assert.deepEqual(calls, [
    ["settings", "set", "library", "postgres", DEFAULT_ADDRESS],
    ["doctor", "--join", "storytree"],
  ], "with PGUSER unset, the address names the storytree_library user");

  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: DEFAULT_ADDRESS } }));
  calls.length = 0;
  connectCloud({ root, home, env: { ...CLOUD }, run });
  assert.deepEqual(calls, [], "a container whose library is already set is left alone");
});

test("3.6 the cloud environment's PGUSER, when set, is the user the library's address names", (t) => {
  const { root, home, calls, run } = cloud(t);
  connectCloud({ root, home, env: { ...CLOUD, PGUSER: "storytree_cloud" }, run });
  assert.deepEqual(calls[0], ["settings", "set", "library", "postgres", "wss://storytree_cloud@library.storytree.dev/postgres"]);
});

test("3.6 the cloud environment's STORYTREE_LIBRARY_ADDRESS, when set, is the address given", (t) => {
  const { root, home, calls, run } = cloud(t);
  connectCloud({ root, home, env: { ...CLOUD, STORYTREE_LIBRARY_ADDRESS: "wss://someone@elsewhere.example/db" }, run });
  assert.deepEqual(calls[0], ["settings", "set", "library", "postgres", "wss://someone@elsewhere.example/db"]);
});

test("3.6 outside a cloud container, or in one without the route's Access token, no setting is touched", (t) => {
  const { root, home, calls, run } = cloud(t);
  connectCloud({ root, home, env: { CF_ACCESS_CLIENT_ID: "id" }, run });
  connectCloud({ root, home, env: { CLAUDE_CODE_REMOTE: "true" }, run });
  assert.deepEqual(calls, []);
});

test("3.6 a setting that cannot be made is logged and stops the rest, never failing the session", (t) => {
  const { root, home } = cloud(t);
  const calls = [];
  const lines = [];
  const result = connectCloud({ root, home, env: { ...CLOUD }, run: (args) => (calls.push(args), { ok: false, code: 3 }), log: (line) => lines.push(line) });
  assert.equal(result.ok, false);
  assert.equal(calls.length, 1, "no approval is tried once the address could not be set");
  assert.match(lines.join("\n"), /storytree settings set library .* failed \(exit 3\)/);
});

test("3.6 approving a cloud container's checkout leaves its committed .storytree.json as it was, and takes away the .storytree files joining wrote", (t) => {
  const { root, home } = cloud(t);
  const marker = path.join(root, ".storytree.json");
  const before = readFileSync(marker, "utf8");
  const run = (args) => {
    if (args[0] === "doctor") {
      mkdirSync(path.join(root, ".storytree"), { recursive: true });
      writeFileSync(path.join(root, ".storytree", "project.json"), JSON.stringify({ project: "storytree", identity: "604280" }, null, 2));
      writeFileSync(path.join(root, ".storytree", ".gitignore"), "*.local.json\n");
    }
    return { ok: true, code: 0 };
  };
  connectCloud({ root, home, env: { ...CLOUD }, run });
  assert.equal(readFileSync(marker, "utf8"), before);
  assert.equal(existsSync(path.join(root, ".storytree")), false, "the folder joining made is gone");
});

function floored(t, floor = ">=24.20.0") {
  const root = mkdtempSync(path.join(tmpdir(), "cloud-node-"));
  t.after(() => removeTemp(root));
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ engines: { node: floor } }));
  return { root, envFile: path.join(root, "claude-env.sh") };
}

const INSTALLED = new Map([
  [path.join("/opt", "node22", "bin", "node"), "v22.23.4"],
  [path.join("/opt", "node24", "bin", "node"), "v24.22.2"],
  [path.join("/opt", "node24old", "bin", "node"), "v24.19.0"],
  [path.join("/opt", "node26", "bin", "node"), "v26.1.0"],
]);
const versionOf = (bin) => INSTALLED.get(bin);

test("3.8 a cloud container whose Node is below the engines floor gets the newest installed Node meeting it first on the session's path, once", (t) => {
  const { root, envFile } = floored(t);
  const env = { CLAUDE_CODE_REMOTE: "true", CLAUDE_ENV_FILE: envFile };
  const result = cloudNode({ root, env, version: "v22.23.4", nodes: [...INSTALLED.keys()], versionOf });
  const dir = path.join("/opt", "node26", "bin");
  assert.equal(result.dir, dir);
  assert.equal(readFileSync(envFile, "utf8"), `export PATH='${dir}':"$PATH"\n`);

  cloudNode({ root, env, version: "v22.23.4", nodes: [...INSTALLED.keys()], versionOf });
  assert.equal(readFileSync(envFile, "utf8"), `export PATH='${dir}':"$PATH"\n`, "a second session start adds no second line");
});

test("3.8 with no installed Node meeting the floor, the cloud session is told the floor and the Node it has, and its path is left as it was", (t) => {
  const { root, envFile } = floored(t);
  const nodes = [path.join("/opt", "node22", "bin", "node"), path.join("/opt", "node24old", "bin", "node")];
  const result = cloudNode({ root, env: { CLAUDE_CODE_REMOTE: "true", CLAUDE_ENV_FILE: envFile }, version: "v22.23.4", nodes, versionOf });
  assert.equal(result.dir, undefined);
  assert.match(result.message, /v22\.23\.4 is below this project's floor, node >=24\.20\.0/);
  assert.match(result.message, /no installed Node\.js meets it/);
  assert.equal(existsSync(envFile), false);
});

test("3.8 a found Node with no CLAUDE_ENV_FILE to write is named to the session to put first on its path", (t) => {
  const { root } = floored(t);
  const result = cloudNode({ root, env: { CLAUDE_CODE_REMOTE: "true" }, version: "v22.23.4", nodes: [...INSTALLED.keys()], versionOf });
  assert.match(result.message, new RegExp(`export PATH='${path.join("/opt", "node26", "bin").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}':"\\$PATH"`));
});

test("3.8 outside a cloud container, or at the floor, the session's path is left as it was", (t) => {
  const { root, envFile } = floored(t);
  const nodes = [...INSTALLED.keys()];
  assert.deepEqual(cloudNode({ root, env: { CLAUDE_ENV_FILE: envFile }, version: "v22.23.4", nodes, versionOf }), {});
  assert.deepEqual(cloudNode({ root, env: { CLAUDE_CODE_REMOTE: "true", CLAUDE_ENV_FILE: envFile }, version: "v24.20.0", nodes, versionOf }), {});
  assert.equal(existsSync(envFile), false);
});

async function serveNode(root, options) {
  const given = [];
  const code = await serve({ root, waitMs: 0, log: () => {}, start: async (...args) => (given.push(args), 0), ...options });
  assert.equal(code, 0);
  assert.equal(given.length, 1);
  assert.equal(given[0][0], root);
  return given[0][1];
}

test("3.14 in a cloud container whose Node is below the floor, the tool server starts under the newest installed Node meeting it, and the session's path file is not written", async (t) => {
  const { root, envFile } = floored(t);
  const env = { CLAUDE_CODE_REMOTE: "true", CLAUDE_ENV_FILE: envFile };
  const node = await serveNode(root, { env, version: "v22.23.4", nodes: [...INSTALLED.keys()], versionOf });
  assert.equal(node, path.join("/opt", "node26", "bin", "node"));
  assert.equal(existsSync(envFile), false);
});

test("3.14 outside a cloud container, at or above the floor, or with no installed Node meeting it, the tool server starts under the Node that runs serve", async (t) => {
  const { root, envFile } = floored(t);
  const nodes = [...INSTALLED.keys()];
  const cloud = { CLAUDE_CODE_REMOTE: "true", CLAUDE_ENV_FILE: envFile };
  assert.equal(await serveNode(root, { env: { CLAUDE_ENV_FILE: envFile }, version: "v22.23.4", nodes, versionOf }), process.execPath, "not a cloud container");
  assert.equal(await serveNode(root, { env: cloud, version: "v24.20.0", nodes, versionOf }), process.execPath, "at the floor");
  const below = [path.join("/opt", "node22", "bin", "node"), path.join("/opt", "node24old", "bin", "node")];
  assert.equal(await serveNode(root, { env: cloud, version: "v22.23.4", nodes: below, versionOf }), process.execPath, "none meeting it");
  assert.equal(existsSync(envFile), false);
});

test("3.8 each installed Node's version is read by running it", (t) => {
  const { root, envFile } = floored(t, ">=1.0.0");
  const result = cloudNode({ root, env: { CLAUDE_CODE_REMOTE: "true", CLAUDE_ENV_FILE: envFile }, version: "v0.12.0", nodes: [process.execPath, path.join(root, "no-node-here")] });
  assert.equal(result.dir, path.dirname(process.execPath));
});

test("3.8 the session-start hook's heads-up carries what the Node check found, even when the install succeeded", () => {
  const output = JSON.parse(hookOutput({ ok: true, code: 0 }, "/repo", ["no Node meets the floor"]));
  assert.equal(output.hookSpecificOutput.additionalContext, "no Node meets the floor");
  assert.equal(hookOutput({ ok: true, code: 0 }, "/repo", []), "");
});

test("3.8 the Node.js binaries searched are each /opt/<name>/bin/node, then each on the path, once each and only those that exist", (t) => {
  const { root } = floored(t);
  const opt = path.join(root, "opt");
  for (const name of ["node24", "empty"]) mkdirSync(path.join(opt, name, "bin"), { recursive: true });
  writeFileSync(path.join(opt, "node24", "bin", "node"), "");
  const onPath = path.join(root, "bin");
  mkdirSync(onPath);
  writeFileSync(path.join(onPath, "node"), "");
  const PATH = ["", onPath, path.join(opt, "node24", "bin"), onPath, path.join(root, "nowhere")].join(path.delimiter);
  assert.deepEqual(installedNodes({ PATH }, opt), [path.join(opt, "node24", "bin", "node"), path.join(onPath, "node")]);
  assert.deepEqual(installedNodes({}, path.join(root, "no-opt")), [], "no /opt and no PATH finds none");
});

function cloudEnv() {
  const env = { ...process.env, CLAUDE_CODE_REMOTE: "true" };
  delete env.CF_ACCESS_CLIENT_ID;
  delete env.CLAUDE_ENV_FILE;
  return env;
}

test("3.9 a cloud container's session-start hook fetches origin's main, without its tags, whatever branch the checkout is on", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(root, "switch", "-c", "claude/session");
  await git(remote, "commit", "--allow-empty", "-m", "main moved on");
  await git(remote, "tag", "v9");
  const head = await git(remote, "rev-parse", "HEAD");
  const hook = await run(process.execPath, [script, "--hook", "--root", root], { env: cloudEnv() });
  assert.equal(hook.status, 0);
  assert.equal(await git(root, "rev-parse", "refs/remotes/origin/main"), head, "origin/main is today's main");
  assert.equal(await git(root, "tag", "--list"), "", "no tags are fetched");
  assert.equal(await git(root, "branch", "--show-current"), "claude/session", "the checkout is left on its branch");
});

test("3.9 outside a cloud container origin/main is not fetched", async (t) => {
  const { root, remote } = await repoPair(t);
  await git(root, "switch", "-c", "feature");
  const before = await git(root, "rev-parse", "refs/remotes/origin/main");
  await git(remote, "commit", "--allow-empty", "-m", "main moved on");
  assert.deepEqual(cloudMain({ root, env: {} }), { fetched: false });
  assert.equal(await git(root, "rev-parse", "refs/remotes/origin/main"), before);
});

test("3.9 a cloud fetch that fails or runs past its time limit is logged, never thrown, and the hook still exits 0", async (t) => {
  const { root } = await repoPair(t);
  await git(root, "switch", "-c", "claude/session");
  await git(root, "remote", "set-url", "origin", path.join(root, "no-such-remote"));
  const lines = [];
  assert.deepEqual(cloudMain({ root, env: { CLAUDE_CODE_REMOTE: "true" }, log: (line) => lines.push(line) }), { fetched: false });
  assert.match(lines.join("\n"), /could not fetch origin's main/);
  const slow = [];
  cloudMain({ root, env: { CLAUDE_CODE_REMOTE: "true" }, fetchMs: 1, log: (line) => slow.push(line) });
  assert.match(slow.join("\n"), /could not fetch origin's main.*1 ms/);
  const hook = await run(process.execPath, [script, "--hook", "--root", root], { env: cloudEnv() });
  assert.equal(hook.status, 0);
});

function pinned(t, pin) {
  const root = mkdtempSync(path.join(tmpdir(), "provision-pin-"));
  t.after(() => removeTemp(root));
  if (pin !== undefined) writeFileSync(path.join(root, ".node-version"), `${pin}\n`);
  return root;
}

test("3.10 on Windows a Node.js other than the pin is named with winget's command for exactly the pinned version, never a bare upgrade", (t) => {
  const root = pinned(t, "24.22.1");
  const message = pinnedNode({ root, version: "v24.19.0", platform: "win32", env: {} });
  assert.match(message, /Node\.js v24\.19\.0 runs here, but this project pins 24\.22\.1 \(\.node-version\)/);
  assert.match(message, /`winget install --id OpenJS\.NodeJS\.LTS --exact --version 24\.22\.1 --force`/);
  assert.doesNotMatch(message, /winget upgrade/);
});

test("3.10 where nvm is, the command installs the pinned version and makes it nvm's default", (t) => {
  const root = pinned(t, "24.22.1");
  const message = pinnedNode({ root, version: "v24.23.0", platform: "linux", env: { NVM_DIR: "/home/u/.nvm" } });
  assert.match(message, /Node\.js v24\.23\.0 runs here, but this project pins 24\.22\.1/);
  assert.match(message, /`nvm install 24\.22\.1 && nvm alias default 24\.22\.1`/);
});

test("3.10 with no version manager it knows, the session is told the exact version to install", (t) => {
  const root = pinned(t, "24.22.1");
  assert.match(pinnedNode({ root, version: "v26.13.0", platform: "darwin", env: {} }), /install Node\.js 24\.22\.1 exactly/);
});

test("3.10 the pinned Node.js, or a root with no pin, says nothing", (t) => {
  assert.equal(pinnedNode({ root: pinned(t, "24.22.1"), version: "v24.22.1", platform: "win32", env: {} }), undefined);
  assert.equal(pinnedNode({ root: pinned(t, undefined), version: "v24.19.0", platform: "win32", env: {} }), undefined);
});

const cloudFactory = (options) => provisionWorktree.cloudFactory(options);
const FACTORY_URL = "https://github.com/HuaMick/storytree-factory.git";
const FACTORY_TOKEN = "github_pat_11AAtestTOKEN0042";
const FACTORY_TOKEN_BASE64 = "eC1hY2Nlc3MtdG9rZW46Z2l0aHViX3BhdF8xMUFBdGVzdFRPS0VOMDA0Mg==";
const PLUGIN_NAMED = ["settings", "set", "module", "micks-dev-loop", "plugin", "micks-dev-loop"];

function linkTarget(file) {
  try {
    return lstatSync(file).isSymbolicLink() ? realpathSync(file) : undefined;
  } catch {
    return undefined;
  }
}

function factory(t, { gitStatus = 0, installOk = true, runOk = true, clones = true } = {}) {
  const base = mkdtempSync(path.join(tmpdir(), "cloud-factory-"));
  t.after(() => removeTemp(base));
  const root = path.join(base, "checkout");
  const home = path.join(base, ".storytree", "0.3");
  mkdirSync(root, { recursive: true });
  mkdirSync(home, { recursive: true });
  const folder = path.join(base, ".storytree", "your-factory");
  const steps = [];
  const lines = [];
  const git = (args, options = {}) => {
    steps.push({ step: "git", args, env: options.env });
    if (gitStatus === 0 && clones && args[0] === "clone") mkdirSync(path.join(args.at(-1), ".git"), { recursive: true });
    return { status: gitStatus };
  };
  const install = (dir) => {
    steps.push({ step: "install", args: [dir], linked: linkTarget(path.join(dir, "storytree")) });
    return installOk ? { ok: true, code: 0 } : { ok: false, code: 1 };
  };
  const run = (args) => {
    steps.push({ step: "run", args });
    return runOk ? { ok: true, code: 0 } : { ok: false, code: 2 };
  };
  const options = {
    root, home, env: { CLAUDE_CODE_REMOTE: "true", FACTORY_READ_TOKEN: FACTORY_TOKEN }, factory: FACTORY_URL,
    tokenVar: "FACTORY_READ_TOKEN", plugin: "micks-dev-loop", git, run, install, log: (line) => lines.push(line),
  };
  return { base, root, home, folder, steps, lines, options };
}

function assertTokenKeptOut({ steps, lines }, result) {
  const seen = [...steps.map((s) => JSON.stringify(s.args)), ...lines, result?.message ?? ""].join("\n");
  assert.equal(seen.includes(FACTORY_TOKEN), false, "the token is in an argument, a log line or the message");
  assert.equal(seen.includes(FACTORY_TOKEN_BASE64), false, "the token's base64 is in an argument, a log line or the message");
}

test("3.12 a cloud container clones the factory its hook names into the home's factory folder, the address and folder after -- so git never reads them as options, links the checkout as storytree, installs it, then names its plugin", (t) => {
  const f = factory(t);
  const result = cloudFactory(f.options);
  assert.equal(result.ok, true);
  assert.equal(result.done, true);
  assert.deepEqual(f.steps.map((s) => s.step), ["git", "install", "run"]);
  assert.deepEqual(f.steps[0].args, ["clone", "--depth", "1", "--", FACTORY_URL, f.folder], "a home at .storytree/0.3 has its factory at .storytree/your-factory, the address and folder after -- so git never reads them as options");
  assert.deepEqual(f.steps[1].args, [f.folder]);
  assert.equal(f.steps[1].linked, realpathSync(f.root), "the checkout is linked into the factory before it is installed");
  assert.deepEqual(f.steps[2].args, PLUGIN_NAMED);
  assert.equal(linkTarget(path.join(f.folder, "storytree")), realpathSync(f.root));
  assertTokenKeptOut(f, result);
});

test("3.12 the token reaches git only as an Authorization header in git's environment, never in an argument, a log line or the message", (t) => {
  const f = factory(t);
  const result = cloudFactory(f.options);
  const env = f.steps[0].env;
  assert.equal(env.GIT_CONFIG_COUNT, "1");
  assert.equal(env.GIT_CONFIG_KEY_0, "http.extraHeader");
  assert.equal(env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${FACTORY_TOKEN_BASE64}`);
  assertTokenKeptOut(f, result);

  const failing = factory(t, { gitStatus: 128 });
  const failed = cloudFactory(failing.options);
  assert.ok(failing.lines.length > 0, "the failed clone is logged");
  assertTokenKeptOut(failing, failed);
});

test("3.12 an already-cloned factory is fast-forwarded from the named repository's main, the address after -- so git never reads it as an option, and an existing storytree link is replaced by one to this checkout", (t) => {
  const f = factory(t);
  mkdirSync(path.join(f.folder, ".git"), { recursive: true });
  const old = path.join(f.base, "old-checkout");
  mkdirSync(old);
  symlinkSync(old, path.join(f.folder, "storytree"), "junction");
  const result = cloudFactory(f.options);
  assert.equal(result.ok, true);
  assert.equal(result.done, true);
  assert.deepEqual(f.steps.map((s) => s.step), ["git", "install", "run"]);
  assert.deepEqual(f.steps[0].args, ["-C", f.folder, "pull", "--ff-only", "--", FACTORY_URL, "main"], "the address follows -- so git never reads it as an option");
  assert.equal(f.steps[0].env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${FACTORY_TOKEN_BASE64}`);
  assert.equal(linkTarget(path.join(f.folder, "storytree")), realpathSync(f.root));
  assert.equal(existsSync(old), true, "the old link's target is left alone");
  assertTokenKeptOut(f, result);
});

test("3.12 the factory folder is STORYTREE_FACTORY when set, else your-factory inside a home whose parent is not .storytree", (t) => {
  const named = factory(t);
  const elsewhere = path.join(named.base, "elsewhere-factory");
  cloudFactory({ ...named.options, env: { ...named.options.env, STORYTREE_FACTORY: elsewhere } });
  assert.deepEqual(named.steps[0].args, ["clone", "--depth", "1", "--", FACTORY_URL, elsewhere]);
  assert.equal(linkTarget(path.join(elsewhere, "storytree")), realpathSync(named.root));
  assert.equal(existsSync(named.folder), false, "the home's default folder is not used");

  const plain = factory(t);
  const home = path.join(plain.base, "plain-home");
  mkdirSync(home);
  cloudFactory({ ...plain.options, home });
  assert.deepEqual(plain.steps[0].args, ["clone", "--depth", "1", "--", FACTORY_URL, path.join(home, "your-factory")]);
});

test("3.12 outside a cloud container, or with no factory named, nothing runs and nothing is said", (t) => {
  const f = factory(t);
  for (const remote of [undefined, "false"]) {
    const env = { FACTORY_READ_TOKEN: FACTORY_TOKEN, ...(remote === undefined ? {} : { CLAUDE_CODE_REMOTE: remote }) };
    assert.deepEqual(cloudFactory({ ...f.options, env }), { ok: true, done: false }, `CLAUDE_CODE_REMOTE=${remote}`);
  }
  assert.deepEqual(cloudFactory({ ...f.options, factory: undefined }), { ok: true, done: false }, "in the cloud with no --factory");
  assert.deepEqual(f.steps, []);
  assert.deepEqual(f.lines, []);
  assert.equal(existsSync(f.folder), false);
});

test("3.12 in the cloud with the factory named but its token variable unset or empty, nothing runs and the session is told that variable is not set", (t) => {
  const f = factory(t);
  for (const env of [{ CLAUDE_CODE_REMOTE: "true" }, { CLAUDE_CODE_REMOTE: "true", OTHER_FACTORY_TOKEN: "" }]) {
    const result = cloudFactory({ ...f.options, env, tokenVar: "OTHER_FACTORY_TOKEN" });
    assert.equal(result.done, false);
    assert.match(result.message ?? "", /OTHER_FACTORY_TOKEN/, "the message names the variable the hook was given");
    assert.match(result.message ?? "", /not set|unset/i);
  }
  assert.deepEqual(f.steps, []);
  assert.equal(existsSync(f.folder), false);
});

test("3.12 a failed step is logged naming it and stops the rest, never failing the session", (t) => {
  const cases = [
    { step: /clone/, options: { gitStatus: 128 }, ran: ["git"] },
    { step: /pull/, options: { gitStatus: 1 }, cloned: true, ran: ["git"] },
    { step: /link/, options: { clones: false }, folderIsFile: true, ran: ["git"] },
    { step: /install/, options: { installOk: false }, ran: ["git", "install"] },
    { step: /settings set module micks-dev-loop plugin micks-dev-loop/, options: { runOk: false }, ran: ["git", "install", "run"] },
  ];
  for (const { step, options, cloned, folderIsFile, ran } of cases) {
    const f = factory(t, options);
    if (cloned) mkdirSync(path.join(f.folder, ".git"), { recursive: true });
    if (folderIsFile) writeFileSync(f.folder, "not a folder");
    const result = cloudFactory(f.options);
    assert.equal(result.ok, false, String(step));
    assert.equal(result.done, false, String(step));
    assert.deepEqual(f.steps.map((s) => s.step), ran, `nothing runs after the failed ${step}`);
    assert.ok(f.lines.some((line) => step.test(line) && /fail/i.test(line)), `a log line names the failed ${step}: ${f.lines.join(" | ")}`);
    assertTokenKeptOut(f, result);
  }
});

function ownPlugin(f, name = "micks-dev-loop") {
  mkdirSync(path.join(f.root, "factory", "plugins", name), { recursive: true });
  writeFileSync(path.join(f.root, "factory", "plugins", name, "package.json"), JSON.stringify({ name }));
  return f;
}
const namings = (f) => f.steps.filter((s) => s.step === "run").map((s) => s.args);

test("3.18 · a cloud session names a plugin that stands in the checkout's own factory/plugins with no token and no clone", (t) => {
  for (const env of [{ CLAUDE_CODE_REMOTE: "true" }, { CLAUDE_CODE_REMOTE: "true", FACTORY_READ_TOKEN: "" }]) {
    const f = ownPlugin(factory(t));
    const result = cloudFactory({ ...f.options, env });
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(f.steps.map((s) => [s.step, s.args]), [["run", PLUGIN_NAMED]]);
    assert.equal(existsSync(f.folder), false);
  }
  const other = ownPlugin(factory(t), "another-plugin");
  cloudFactory({ ...other.options, env: { CLAUDE_CODE_REMOTE: "true" } });
  assert.deepEqual(other.steps, [], "another plugin in the checkout does not stand for the one the hook names");
  const local = ownPlugin(factory(t));
  cloudFactory({ ...local.options, env: {} });
  assert.deepEqual(local.steps, [], "outside a cloud container nothing is named");
});

test("3.18 · a plugin that stands in the checkout stays named, and is named once, when the clone the hook also names fails or cannot be installed, and the clone is still made when its token is set", (t) => {
  for (const [options, ran] of [[{}, ["git", "install"]], [{ gitStatus: 128 }, ["git"]], [{ installOk: false }, ["git", "install"]]]) {
    const f = ownPlugin(factory(t, options));
    cloudFactory(f.options);
    assert.deepEqual(namings(f), [PLUGIN_NAMED], JSON.stringify(options));
    assert.deepEqual(f.steps.filter((s) => s.step !== "run").map((s) => s.step), ran, JSON.stringify(options));
  }
});

test("3.18 · when naming the plugin that stands in the checkout fails, the step is logged, the result is that failure and no clone is attempted, with the clone's token set or unset", (t) => {
  for (const env of [{ CLAUDE_CODE_REMOTE: "true" }, { CLAUDE_CODE_REMOTE: "true", FACTORY_READ_TOKEN: FACTORY_TOKEN }]) {
    const f = ownPlugin(factory(t, { runOk: false }));
    const result = cloudFactory({ ...f.options, env });
    assert.deepEqual(result, { ok: false, done: false }, JSON.stringify(env));
    assert.deepEqual(f.steps.map((s) => [s.step, s.args]), [["run", PLUGIN_NAMED]]);
    assert.equal(existsSync(f.folder), false);
    assert.ok(f.lines.some((line) => /settings set module micks-dev-loop plugin micks-dev-loop.*fail/i.test(line)), f.lines.join(" | "));
  }
});

test("3.12 as a cloud session-start hook given --factory, --factory-token and --factory-plugin with that token variable unset, it exits 0 and tells the session that the factory at that address was not loaded because that variable is not set", async (t) => {
  const root = worktree(t, "current");
  const home = mkdtempSync(path.join(tmpdir(), "cloud-factory-home-"));
  t.after(() => removeTemp(home));
  const env = { ...cloudEnv(), STORYTREE_HOME: home, GIT_CEILING_DIRECTORIES: path.dirname(root) };
  delete env.ST_TEST_FACTORY_TOKEN;
  delete env.STORYTREE_FACTORY;
  const address = "https://factory.invalid/storytree-factory.git";
  const hook = await run(process.execPath, [
    script, "--hook", "--root", root, "--factory", address, "--factory-token", "ST_TEST_FACTORY_TOKEN", "--factory-plugin", "p",
  ], { env });
  assert.equal(hook.status, 0, hook.stderr);
  const output = JSON.parse(hook.stdout).hookSpecificOutput;
  assert.equal(output.hookEventName, "SessionStart");
  assert.equal(
    output.additionalContext,
    "The factory https://factory.invalid/storytree-factory.git was not loaded: its token variable ST_TEST_FACTORY_TOKEN is not set in this cloud session.",
  );
  assert.equal(existsSync(path.join(home, "your-factory")), false, "nothing is cloned into the home");
});
