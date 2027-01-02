import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { chmod, mkdir, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";

import { COMMANDS, EXPORTER, NEW_CLAUDE_TOKEN, OWNER, OWNER_SECRET, PLUGIN, POOL_USER, PRIVATE_KEY, PUBLIC_KEY, sandbox } from "./fixtures/pool-user-system.mjs";
import { main as studyMain } from "./study-role.mjs";

const skip = process.platform !== "linux" && "platform:linux: box/pool-user/install.sh is the Mint box's bash script";
const listed = (calls) => calls.map((call) => call.words.join(" ")).join("\n");
const topLevel = (done) => done.calls.filter((call) => call.runAs === "root");
const named = (done, name) => done.calls.filter((call) => basename(call.words[0]) === name);

function shellWords(line) {
  const words = [];
  let word = "";
  let quote = "";
  let started = false;
  for (let at = 0; at < line.length; at++) {
    const char = line[at];
    if (quote === "'") {
      if (char === "'") quote = "";
      else word += char;
      started = true;
    } else if (quote === '"') {
      if (char === '"') quote = "";
      else if (char === "\\" && at + 1 < line.length) word += line[++at];
      else word += char;
      started = true;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === "\\" && at + 1 < line.length) {
      word += line[++at];
      started = true;
    } else if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

function printedPlan(stdout) {
  return stdout.split("\n").flatMap((original) => {
    const line = original.trim().replace(/^(?:would run:|dry run:|\+)\s*/, "");
    const words = shellWords(line);
    return COMMANDS.includes(basename(words[0] ?? "")) ? [words] : [];
  });
}

function appliedPlan(stdout, helperInstaller) {
  return printedPlan(stdout).map((words) => words[0] === helperInstaller ? [...words, "--apply"] : words);
}

function deployKeyPlan(stdout) {
  return stdout.split("\n").flatMap((line) => {
    const words = shellWords(line);
    const at = words.indexOf("gh");
    return at >= 0 && words[at + 1] === "repo" && words[at + 2] === "deploy-key" ? [words.slice(at)] : [];
  });
}

function succeeded(done, what) {
  assert.equal(done.status, 0, `${what}: ${done.stderr}\n${done.stdout}`);
  assert.equal(done.error, undefined, `${what}: the command started`);
}

function noSecrets(done) {
  const exposed = `${done.stdout}\n${done.stderr}\n${listed(done.calls)}`;
  const publicIdentity = PUBLIC_KEY.split(/\s+/).slice(0, 2).join(" ");
  for (const [label, secret] of [["owner credential", OWNER_SECRET], ["Claude token", NEW_CLAUDE_TOKEN], ["private key", PRIVATE_KEY], ["public key", PUBLIC_KEY], ["public key type and body", publicIdentity], ["public key body", publicIdentity.split(" ")[1]]]) assert.equal(exposed.includes(secret), false, `output and argv omit the ${label}`);
  for (const call of done.calls) {
    for (const word of call.words) {
      for (const match of word.matchAll(/\bPASSWORD\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;]+))/gi)) {
        const value = match[1] ?? match[2] ?? match[3];
        assert.ok(value.startsWith("$"), "no literal password reaches command arguments");
      }
    }
  }
}

test("40.1 · without --apply the installer prints a non-empty ordered plan, runs no mutating command and changes no fixture file", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.dry();
  succeeded(done, "the default dry run");
  assert.equal(done.calls.length, 0, `no mutating command ran: ${listed(done.calls)}`);
  assert.equal(done.unchanged, true, "the owner, pool, App, runtime and backup fixture files are unchanged");
  assert.ok(printedPlan(done.stdout).length > 0, `the ordered plan is printed: ${done.stdout}`);
  noSecrets(done);
});

test("40.1 · a token-bearing dry run prints the token-storage operation without performing it or exposing the token", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.dry([], { input: NEW_CLAUDE_TOKEN });
  succeeded(done, "dry run with a synthetic token on stdin");
  assert.equal(done.calls.length, 0, `token storage is not performed: ${listed(done.calls)}`);
  assert.equal(done.unchanged, true, "the token-bearing dry run leaves credentials and all other fixture files unchanged");
  assert.ok(printedPlan(done.stdout).some((words) => words[0] === "runuser" && words.some((word) => word.includes("STORYTREE_NEW_CLAUDE_TOKEN"))), `the token-storage operation is printed: ${done.stdout}`);
  noSecrets(done);
});

test("40.1 · terminal stdin is not read as a Claude token and no token-storage operation is printed", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.dry([], { terminal: true, input: NEW_CLAUDE_TOKEN });
  succeeded(done, "dry run with terminal stdin");
  assert.equal(done.calls.length, 0, `the terminal dry run performs no mutation: ${listed(done.calls)}`);
  assert.equal(done.unchanged, true, "terminal input changes no fixture file");
  assert.equal(done.stdout.includes("STORYTREE_NEW_CLAUDE_TOKEN"), false, "terminal input does not select token storage");
  noSecrets(done);
});

test("40.1 · malformed arguments, a non-root caller, an absent owner and each missing runtime or App prerequisite are refused before any mutation in dry-run and apply modes", { skip }, async (t) => {
  const control = await sandbox(t);
  succeeded(await control.dry(), "the valid dry-run control");
  const cases = [
    ["an unknown option", ["--aply"], {}],
    ["a duplicated apply mode", ["--apply", "--apply"], {}],
    ["a duplicated undo mode", ["--undo", "--undo"], {}],
    ["a duplicated deploy-key upload mode", ["--upload-deploy-keys", "--upload-deploy-keys"], {}],
    ["deploy-key upload combined with undo", ["--undo", "--upload-deploy-keys"], {}],
    ["an option followed by another option", ["--node-dir", "--upload-deploy-keys"], {}],
    ["a missing option value", ["--owner"], {}],
    ["a root sudo caller", [], { env: { SUDO_USER: "root" } }],
    ["an explicit root owner", ["--owner", "root"], {}],
    ["a known owner with an unavailable home", [], { ownerHomeUnavailable: true }],
    ["default Node discovery with Node absent", [], { discover: true, missingCommand: "node", pathOnly: true }],
    ["a selected Node that does not execute", [], { nodeFails: true }],
    ["default Claude discovery with Claude absent", [], { discover: true, missingCommand: "claude", pathOnly: true }],
    ["deploy-key upload with gh absent", ["--upload-deploy-keys"], { missingCommand: "gh", pathOnly: true }],
    ["a non-root caller", [], { uid: 42000 }],
    ["no non-root owner", [], { env: { SUDO_USER: "" } }],
    ["an unknown owner", ["--owner", "no-such-owner-40"], {}],
    ["an invalid owner name", ["--owner", "bad/owner-40"], {}],
    ["an invalid pool-user name", ["--pool-user", "bad/pool-40"], {}],
    ["an empty pool-user name", ["--pool-user", ""], {}],
    ["a missing Node directory", ["--node-dir", "/no-such-node-dir-40"], {}],
    ["the wrong Node version", [], { env: { STORYTREE_TEST_NODE_VERSION: "v23.11.0" } }],
    ["a missing pnpm launcher", [], { missingPnpm: true }],
    ["a missing Claude executable", ["--claude", "/no-such-claude-40"], {}],
    ["a missing App folder", ["--app-files", "/no-such-app-files-40"], {}],
    ["a missing automation.json", [], { missingApp: "json" }],
    ["a missing automation.pem", [], { missingApp: "pem" }],
    ["a missing required system command", [], { missingCommand: "openssl", pathOnly: true }],
    ["a missing repository prerequisite", [], { missingRepository: "factory/plugins/micks-agent-runner/box/agent-pool.json" }],
    ["a non-executable fixed helper", [], { helperNonExecutable: true }],
    ["a missing backup source", [], { missingBackupSource: true }]
  ];
  for (const [what, extra, settings] of cases) {
    for (const apply of [false, true]) {
      const box = await sandbox(t, settings);
      const done = await box.run([...extra, ...(apply && !extra.includes("--apply") ? ["--apply"] : [])], settings);
      assert.notEqual(done.status, 0, `${what} is refused (${[...extra, ...(apply ? ["--apply"] : [])].join(" ")}): ${done.stdout}`);
      assert.equal(done.calls.length, 0, `${what}: no mutation command ran: ${listed(done.calls)}`);
      assert.ok(done.stderr.trim(), `${what}: the refusal says why`);
      noSecrets(done);
    }
  }
});

async function assertPostgresPrerequisiteRefused(t, what, settings, refusal, probes) {
  const box = await sandbox(t, settings);
  const before = await box.snapshot();
  const done = await box.run(["--apply"]);
  assert.notEqual(done.status, 0, `${what}: ${done.stdout}`);
  assert.match(done.stderr, refusal, `${what}: the refusal names the failed PostgreSQL prerequisite`);
  assert.ok(JSON.stringify(await box.snapshot()) === JSON.stringify(before), `${what}: setup changed fixture files before the prerequisite refusal`);
  assert.equal(named(done, "useradd").length + named(done, "usermod").length, 0, `${what}: the pool account and subordinate ids are not changed`);
  assert.equal(named(done, "loginctl").filter((call) => call.words.includes("enable-linger")).length, 0, `${what}: linger is not changed`);
  const sql = named(done, "psql").map((call) => `${call.words.join(" ")}\n${call.stdin}`).join("\n");
  for (const probe of probes) assert.match(sql, probe, `${what}: the prerequisite sweep checks the required PostgreSQL state`);
  noSecrets(done);
}

test("40.1 · a selected owner without PostgreSQL superuser rights is refused before account, runtime, key, clone, helper or linger mutation", { skip }, async (t) => {
  await assertPostgresPrerequisiteRefused(t, "the selected owner is not a PostgreSQL superuser", { ownerNotSuperuser: true }, /superuser/i, [/rolsuper/i]);
});

test("40.1 · an absent storytree_library role is refused before account, runtime, key, clone, helper or linger mutation", { skip }, async (t) => {
  await assertPostgresPrerequisiteRefused(t, "storytree_library is absent", { missingLibraryRole: true }, /storytree_library/, [/pg_roles/i, /storytree_library/]);
});

test("40.1 · an absent box/ssh-retry.sh is refused with every other prerequisite present, before either mode mutates anything", { skip }, async (t) => {
  for (const apply of [false, true]) {
    const box = await sandbox(t, { missingRepository: "factory/plugins/micks-agent-runner/box/ssh-retry.sh" });
    const done = await box.run(apply ? ["--apply"] : []);
    assert.notEqual(done.status, 0, `the missing ssh retry helper is refused: ${done.stdout}`);
    assert.match(done.stderr, /ssh-retry\.sh/);
    assert.equal(done.calls.length, 0, `no pool user, runtime, key or other mutation precedes the refusal: ${listed(done.calls)}`);
    noSecrets(done);
  }
});
test("40.1 · explicit runtime paths need no node or claude on PATH, and optional rootless Docker support needs no Docker commands", { skip }, async (t) => {
  const explicit = await sandbox(t);
  await rm(join(explicit.bin, "node"));
  await rm(join(explicit.bin, "claude"));
  const explicitDone = await explicit.dry();
  succeeded(explicitDone, "explicit Node and Claude paths without PATH stand-ins");
  assert.equal(explicitDone.calls.length, 0, `the explicit-path dry run mutates nothing: ${listed(explicitDone.calls)}`);
  assert.equal(explicitDone.unchanged, true, "the explicit-path dry run preserves fixture files");
  assert.ok(explicitDone.stdout.includes(join(explicit.nodeDir, "node")), `the printed exporter command uses the explicit Node: ${explicitDone.stdout}`);
  const optionalDocker = await sandbox(t);
  await rm(join(optionalDocker.bin, "docker"));
  await rm(join(optionalDocker.bin, "dockerd-rootless-setuptool.sh"));
  const dockerDone = await optionalDocker.dry();
  succeeded(dockerDone, "dry run without optional rootless Docker commands");
  assert.equal(dockerDone.calls.length, 0, `the no-Docker dry run mutates nothing: ${listed(dockerDone.calls)}`);
  assert.equal(dockerDone.unchanged, true, "the no-Docker dry run preserves fixture files");
  const dockerApplied = await optionalDocker.run(["--apply"]);
  succeeded(dockerApplied, "apply without optional rootless Docker commands");
  assert.equal(named(dockerApplied, "docker").length + named(dockerApplied, "dockerd-rootless-setuptool.sh").length, 0, "neither absent Docker command is invoked");
  assert.ok(named(dockerApplied, "install").some((call) => call.words.at(-1) === "/usr/local/bin/storytree-agent"), "later launcher installation still completes");
});

test("40.1 · default discovery finds PATH Node and Claude and the owner's App folder, and installs their explicit paths", { skip }, async (t) => {
  const box = await sandbox(t, { discover: true });
  const dry = await box.dry();
  succeeded(dry, "default Node, Claude and App discovery dry run");
  assert.ok(dry.stdout.includes(join(box.bin, "node")), "the PATH Node becomes the explicit runtime input");
  assert.ok(dry.stdout.includes(join(box.bin, "claude")), "the PATH Claude becomes the explicit engine input");
  assert.ok(dry.stdout.includes(join(box.ownerHome, ".storytree", "github-app")), "the owner's default App folder is used");
  const done = await box.run(["--apply"]);
  succeeded(done, "default discovery apply");
  const helper = named(done, "helper-installer")[0];
  assert.ok(helper?.words.includes(join(box.ownerHome, ".storytree", "github-app")), "the helper receives the discovered App folder");
  assert.ok(named(done, "install").some((call) => call.words.includes(join(box.bin, "claude")) && call.words.includes("/opt/storytree-agents/claude")), "the discovered Claude is installed at the fixed destination");
  const installedClaude = join(box.root, "fixed-runtime", "claude");
  assert.equal(await readFile(installedClaude, "utf8"), await readFile(join(box.bin, "claude"), "utf8"), "the fixed destination contains the Claude file discovered on PATH");
  assert.ok(statSync(installedClaude).mode & 0o111, "the installed Claude remains executable");
  noSecrets(done);
});

test("40.1 · --apply performs the printed top-level command plan in order, adding --apply only to the helper invocation", { skip }, async (t) => {
  const box = await sandbox(t);
  const dry = await box.dry();
  succeeded(dry, "the dry run whose plan is applied");
  const applied = await box.run(["--apply"]);
  succeeded(applied, "apply");
  assert.deepEqual(topLevel(applied).map((call) => call.words), appliedPlan(dry.stdout, box.helperInstaller));
  noSecrets(applied);
});

test("40.1 · --apply stops at the first failed command and runs nothing after it", { skip }, async (t) => {
  for (const failAt of [1, 2, 3]) {
    const box = await sandbox(t);
    const done = await box.run(["--apply"], { failAt });
    assert.notEqual(done.status, 0, `command ${failAt} fails the sitting: ${done.stdout}`);
    assert.equal(done.calls.length, failAt, `only commands through the failure ran: ${listed(done.calls)}\n${done.stderr}`);
    assert.match(done.stderr, /synthetic failure/);
    noSecrets(done);
  }
});

test("40.1 · newly generated public and private key contents, an existing owner credential and a new Claude token never reach output or command arguments", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"], { input: NEW_CLAUDE_TOKEN });
  succeeded(done, "an apply with synthetic secrets");
  noSecrets(done);
  const keyCalls = named(done, "ssh-keygen");
  assert.equal(keyCalls.length, 7, `seven deploy-key pairs are generated: ${listed(done.calls)}`);
  for (const call of keyCalls) {
    const at = call.words.indexOf("-f");
    assert.ok(at > 0 && call.words[at + 1], `the key is identified by its path: ${call.words.join(" ")}`);
  }
  assert.match(done.stdout, /\.pub/);
});

test("40.2 · a repeated --apply leaves the prepared filesystem and generated sign-ins unchanged and creates neither the user nor its keys again", { skip }, async (t) => {
  const box = await sandbox(t);
  const first = await box.run(["--apply"], { input: NEW_CLAUDE_TOKEN });
  succeeded(first, "the first apply");
  const before = await box.snapshot();
  const second = await box.run(["--apply"], { input: NEW_CLAUDE_TOKEN });
  succeeded(second, "the repeated apply");
  assert.deepEqual(await box.snapshot(), before, "the prepared state is unchanged");
  assert.equal(named(second, "useradd").length, 0, `the existing pool user is kept: ${listed(second.calls)}`);
  assert.equal(named(second, "ssh-keygen").length, 0, `the existing deploy keys are kept: ${listed(second.calls)}`);
  noSecrets(second);
});

test("40.2 · pnpm install reruns only for a missing success fingerprint or a changed lockfile", { skip }, async (t) => {
  const box = await sandbox(t, { lockfile: "synthetic-lockfile-v1" });
  const project = join(box.poolHome, "code", "storytree03");
  const marker = join(project, ".storytree", "pool-user-pnpm-install.sha256");
  const installs = (done) => named(done, "pnpm").filter((call) => call.words[1] === "install" && call.cwd === project).length;
  const first = await box.run(["--apply"]);
  succeeded(first, "the initial dependency install");
  assert.equal(installs(first), 1, `the lockfile installs once: ${listed(first.calls)}`);
  assert.equal(existsSync(marker), true, "a successful install leaves its success fingerprint");
  const unchanged = await box.run(["--apply"]);
  succeeded(unchanged, "an unchanged lockfile rerun");
  assert.equal(installs(unchanged), 0, `an unchanged lockfile skips pnpm install: ${listed(unchanged.calls)}`);
  await rm(marker);
  const interrupted = await box.run(["--apply"]);
  succeeded(interrupted, "an interrupted install retry");
  assert.equal(installs(interrupted), 1, `a missing success fingerprint retries pnpm install: ${listed(interrupted.calls)}`);
  await writeFile(join(project, "pnpm-lock.yaml"), "synthetic-lockfile-v2");
  const changed = await box.run(["--apply"]);
  succeeded(changed, "a changed lockfile rerun");
  assert.equal(installs(changed), 1, `a changed lockfile installs again: ${listed(changed.calls)}`);
});

test("40.2 · first apply survives unregistered deploy keys, prints public-key paths and completes later setup", { skip }, async (t) => {
  const box = await sandbox(t, { clonesFail: true });
  const done = await box.run(["--apply"]);
  succeeded(done, "apply before deploy-key registration");
  assert.equal(new Set(done.stdout.split(/\s+/).filter((word) => word.endsWith(".pub"))).size, 7, "all generated public-key paths are printed");
  for (const key of ["storytree_deploy", "website_deploy", "docflow_deploy", "little_forest_deploy", "storytree-bench-slopcode_deploy", "factory_deploy"]) {
    const path = join(box.poolHome, ".ssh", `${key}.pub`);
    assert.ok(done.stdout.split(path).length - 1 >= 2, `${key}'s failed clone repeats its public-key path`);
  }
  assert.ok(done.stdout.includes("pool lanes configuration"), "setup continues through pool settings after the failed clones");
  assert.ok(named(done, "install").some((call) => call.words.includes("/usr/local/bin/storytree-agent")), `setup reaches the final launcher installation: ${listed(done.calls)}`);
  noSecrets(done);
});

test("40.2 · --upload-deploy-keys dry-runs apply's exact list, full-path add and authorized clone plan, applies six registrations with the owner's sign-in and is idempotent", { skip }, async (t) => {
  const box = await sandbox(t, { requireRegisteredKeys: true, poolExists: true });
  const dry = await box.dry(["--upload-deploy-keys"]);
  succeeded(dry, "deploy-key upload dry run");
  const dryLists = named(dry, "gh").filter((call) => call.words[1] === "repo" && call.words[2] === "deploy-key" && call.words[3] === "list");
  assert.equal(dry.calls.filter((call) => !(basename(call.words[0]) === "loginctl" && call.words.includes("show-user")) && !dryLists.includes(call)).length, 0, `the upload dry run changes nothing: ${listed(dry.calls)}`);
  assert.equal(named(dry, "gh").filter((call) => call.words[3] === "add").length, 0, "the dry run performs no deploy-key addition");
  assert.equal(dry.unchanged, true, "the upload dry run preserves every fixture file");
  assert.equal((dry.stdout.match(/gh repo deploy-key add/g) ?? []).length, 6, `all six private clone registrations are in the reviewed plan: ${dry.stdout}`);
  assert.ok(dry.stdout.includes(`GH_CONFIG_DIR=${box.ownerHome}/.config/gh`), "the dry run names the selected owner's existing GitHub CLI configuration");
  const done = await box.run(["--upload-deploy-keys", "--apply"]);
  succeeded(done, "reviewed deploy-key upload apply");
  const lists = named(done, "gh").filter((call) => call.words[1] === "repo" && call.words[2] === "deploy-key" && call.words[3] === "list");
  const adds = named(done, "gh").filter((call) => call.words[1] === "repo" && call.words[2] === "deploy-key" && call.words[3] === "add");
  const repos = ["storytree-ai/storytree", "storytree-ai/storytree-website", "storytree-ai/docflow", "storytree-ai/little-forest", "storytree-ai/storytree-bench-slopcode", "HuaMick/storytree-factory"];
  const dryClones = printedPlan(dry.stdout).filter((words) => words[0] === "runuser" && words.some((word) => word.includes('git clone "$url"')));
  const appliedClones = done.calls.filter((call) => call.words[0] === "runuser" && call.words.some((word) => word.includes('git clone "$url"')));
  assert.deepEqual({ deployKeys: deployKeyPlan(dry.stdout), clones: dryClones }, { deployKeys: named(done, "gh").map((call) => call.words), clones: appliedClones.map((call) => call.words) }, "the dry run prints apply's exact ordered list reads, full-path additions and authorized clone operation");
  assert.equal(dryLists.length, 6, "the dry run actually reads all six deploy-key lists without performing an addition");
  assert.deepEqual(adds.map((call) => call.words[call.words.indexOf("--repo") + 1]).sort(), [...repos].sort(), "exactly the six missing private-clone keys are uploaded");
  assert.deepEqual(adds.map((call) => call.words[4]).sort(), ["storytree_deploy", "website_deploy", "docflow_deploy", "little_forest_deploy", "storytree-bench-slopcode_deploy", "factory_deploy"].map((key) => join(box.poolHome, ".ssh", `${key}.pub`)).sort(), "every add names the generated public key by its full path");
  assert.equal(lists.length, 6, "registration is checked through gh repo deploy-key list --json key");
  for (const call of [...dryLists, ...lists, ...adds]) {
    assert.equal(call.runAs, "root", `GitHub registration is part of the root sitting: ${call.words.join(" ")}`);
    assert.equal(call.environment.GH_CONFIG_DIR, join(box.ownerHome, ".config", "gh"), "the selected owner's existing GitHub CLI configuration is explicit");
  }
  assert.equal(appliedClones.length, 1, "apply runs one clone operation with the authorized repository set");
  assert.ok(appliedClones[0].words.includes(`|${repos.join("|")}|`), "all six registered private repositories and no unnamed authorization reach the clone operation");
  const firstClones = named(done, "git").filter((call) => call.words[1] === "clone");
  assert.equal(firstClones.length, 7, "successful registration permits all six keyed clones and the public clone");
  for (const call of firstClones) assert.equal(existsSync(join(call.words.at(-1), ".git")), true, `the clone completed at ${call.words.at(-1)}`);
  const before = await box.snapshot();
  const rerun = await box.run(["--upload-deploy-keys", "--apply"]);
  succeeded(rerun, "registered keys and existing clones on rerun");
  assert.equal(named(rerun, "gh").filter((call) => call.words[3] === "add").length, 0, "registered keys are not uploaded again");
  assert.equal(named(rerun, "git").filter((call) => call.words[1] === "clone").length, 0, "existing clones are not cloned again");
  assert.equal(named(rerun, "ssh-keygen").length, 0, "registered key files are not generated again");
  assert.deepEqual(await box.snapshot(), before, "the registered rerun leaves prepared files unchanged");
  noSecrets(dry);
  noSecrets(done);
  noSecrets(rerun);
});

test("40.2 · a listed deploy key matches by type and base64 body without its .pub comment, while a wrong key and failed upload cannot authorize the clone", { skip }, async (t) => {
  const registered = await sandbox(t, { requireRegisteredKeys: true, registeredKeys: "matching" });
  const matched = await registered.run(["--upload-deploy-keys", "--apply"]);
  succeeded(matched, "an already registered key body without a comment");
  assert.equal(named(matched, "gh").filter((call) => call.words[3] === "add").length, 0, "the comment-free listed key needs no upload");
  assert.equal(named(matched, "git").filter((call) => call.words[1] === "clone").length, 7, "the already registered exact key permits every clone");
  noSecrets(matched);
  const wrong = await sandbox(t, { requireRegisteredKeys: true, registeredKeys: "wrong", uploadFails: true });
  const failed = await wrong.run(["--upload-deploy-keys", "--apply"]);
  succeeded(failed, "a failed registration still follows the unregistered-clone recovery path");
  assert.equal(named(failed, "git").filter((call) => call.words[1] === "clone" && call.words.at(-1) === join(wrong.poolHome, "code", "storytree03")).length, 0, "a different listed key and failed upload do not permit the storytree clone");
  assert.ok(named(failed, "gh").some((call) => call.words[3] === "add"), "the wrong registered key is not mistaken for the generated key");
  assert.ok(named(failed, "install").some((call) => call.words.at(-1) === "/usr/local/bin/storytree-agent"), "later bounded setup still completes without the registered clone");
  noSecrets(failed);
});
test("40.2 · a failed deploy-key list read still attempts registration and authorizes the clone only after the exact key is added", { skip }, async (t) => {
  const box = await sandbox(t, { requireRegisteredKeys: true, listFails: true, poolExists: true });
  const done = await box.run(["--upload-deploy-keys", "--apply"]);
  succeeded(done, "recovery from failed deploy-key list reads");
  const github = named(done, "gh");
  assert.equal(github.filter((call) => call.words[3] === "list").length, 6, "each unavailable list read is attempted");
  assert.equal(github.filter((call) => call.words[3] === "add").length, 6, "a failed list read falls back to adding the exact key");
  const clones = named(done, "git").filter((call) => call.words[1] === "clone");
  assert.equal(clones.length, 7, "the successful additions permit all six private clones and the public clone");
  for (const call of clones) assert.equal(existsSync(join(call.words.at(-1), ".git")), true, `the recovered clone completed at ${call.words.at(-1)}`);
  assert.ok(named(done, "install").some((call) => call.words.at(-1) === "/usr/local/bin/storytree-agent"), "later launcher setup completes after recovery");
  noSecrets(done);
});

test("40.2 · --undo is dry-run-first, applies only its printed bounded removal plan and can be repeated", { skip }, async (t) => {
  const box = await sandbox(t);
  succeeded(await box.run(["--apply"]), "setup before undo");
  const before = await box.snapshot();
  const dry = await box.dry(["--undo"]);
  succeeded(dry, "dry-run undo");
  assert.equal(dry.calls.length, 0, `dry-run undo runs nothing: ${listed(dry.calls)}`);
  assert.deepEqual(await box.snapshot(), before, "dry-run undo changes nothing");
  const undone = await box.run(["--undo", "--apply"]);
  succeeded(undone, "applied undo");
  assert.deepEqual(topLevel(undone).map((call) => call.words), appliedPlan(dry.stdout, box.helperInstaller));
  assert.ok(named(undone, "systemctl").some((call) => call.words.includes("disable") && call.words.includes("--now") && call.words.includes("storytree-library-backup-status.timer")), `the first undo disables the receipt timer: ${listed(undone.calls)}`);
  assert.ok(named(undone, "helper-installer").some((call) => call.words.includes("--undo") && call.words.includes("--apply")), `the first undo applies the helper's own undo: ${listed(undone.calls)}`);
  const again = await box.run(["--undo", "--apply"]);
  succeeded(again, "repeated undo");
  assert.equal(named(again, "systemctl").some((call) => call.words.includes("disable") && call.words.includes("--now")), false, `repeated undo does not disable an already-removed unit: ${listed(again.calls)}`);
  assert.equal(named(again, "helper-installer").length, 0, `repeated undo does not invoke the already-removed helper installer: ${listed(again.calls)}`);
  noSecrets(undone);
  noSecrets(again);
});

test("40.2 · undo before the pool user exists skips its home cleanup and performs no user or home mutation", { skip }, async (t) => {
  const box = await sandbox(t);
  const dry = await box.dry(["--undo"]);
  succeeded(dry, "undo dry run with no pool user");
  const done = await box.run(["--undo", "--apply"]);
  succeeded(done, "undo apply with no pool user");
  assert.equal(named(done, "runuser").length, 0, `no pool-home script runs without a pool user: ${listed(done.calls)}`);
  assert.equal(named(done, "useradd").length, 0, "undo never creates the missing user");
  for (const call of named(done, "rm")) assert.equal(call.words.some((word) => word.startsWith(box.poolHome)), false, "no empty pool-home path is removed");
});

test("40.2 · undo removes only setup-owned timestamp receipt entries, preserves foreign receipt files and folders, and remains safe to repeat", { skip }, async (t) => {
  const box = await sandbox(t);
  const receipt = join(box.backupSource, "20270101T010203004Z-deadbeef");
  await mkdir(receipt, { recursive: true });
  await writeFile(join(receipt, "manifest.json"), JSON.stringify({ databases: [] }));
  await writeFile(join(receipt, "uploaded.json"), JSON.stringify({ at: "2027-01-01T01:02:03.004Z" }));
  succeeded(await box.run(["--apply"]), "setup with exported receipts");
  const owned = (await readdir(box.exportDest)).filter((name) => /^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/.test(name));
  assert.ok(owned.length > 0, "the control exports timestamp receipt entries");
  await writeFile(join(box.exportDest, "owner-note.txt"), "foreign receipt note");
  await mkdir(join(box.exportDest, "foreign-folder"));
  await writeFile(join(box.exportDest, "foreign-folder", "manifest.json"), "foreign manifest");
  const undone = await box.run(["--undo", "--apply"]);
  succeeded(undone, "undo with foreign receipt content");
  for (const id of owned) assert.equal(existsSync(join(box.exportDest, id)), false, `${id} belongs to setup and is removed`);
  assert.equal(await readFile(join(box.exportDest, "owner-note.txt"), "utf8"), "foreign receipt note");
  assert.equal(await readFile(join(box.exportDest, "foreign-folder", "manifest.json"), "utf8"), "foreign manifest");
  const again = await box.run(["--undo", "--apply"]);
  succeeded(again, "repeated undo with foreign receipt content");
  assert.equal(await readFile(join(box.exportDest, "owner-note.txt"), "utf8"), "foreign receipt note");
  assert.equal(await readFile(join(box.exportDest, "foreign-folder", "manifest.json"), "utf8"), "foreign manifest");
});
test("40.2 · undo preserves both users, clones, deploy keys, database roles and credentials, and no failure reopens the owner's home", { skip }, async (t) => {
  const box = await sandbox(t);
  succeeded(await box.run(["--apply"]), "setup before bounded undo");
  const keptSecrets = await readFile(join(box.ownerHome, ".storytree", "secrets.json"), "utf8");
  const poolCredentials = [
    join(box.poolHome, ".pgpass"),
    join(box.poolHome, ".storytree", "library-host", "pgpass"),
    join(box.poolHome, ".storytree", "library-host", "postgres-password")
  ];
  const keptPoolCredentials = await Promise.all(poolCredentials.map(async (path) => [path, await readFile(path, "utf8")]));
  const undone = await box.run(["--undo", "--apply"]);
  succeeded(undone, "bounded undo");
  const text = `${listed(undone.calls)}\n${undone.calls.map((call) => call.stdin).join("\n")}`;
  assert.equal(/(^|\s)(?:userdel|groupdel|dropuser|dropdb)(\s|$)/m.test(text), false, `undo deletes no user or database role: ${text}`);
  assert.equal(/\bDROP\s+ROLE\b/i.test(text), false, "no DROP ROLE hides in psql stdin");
  for (const kept of [join(box.poolHome, "code"), join(box.poolHome, ".ssh"), join(box.poolHome, ".storytree", "secrets.json"), ...poolCredentials, box.appFiles]) {
    for (const call of named(undone, "rm")) assert.equal(call.words.some((word) => word === kept || word.startsWith(`${kept}/`)), false, `undo preserves ${kept}: ${call.words.join(" ")}`);
  }
  for (const [path, contents] of keptPoolCredentials) assert.ok(await readFile(path, "utf8") === contents, `undo preserves the generated pool sign-in ${path}`);
  assert.equal(await readFile(join(box.ownerHome, ".storytree", "secrets.json"), "utf8"), keptSecrets);
  await chmod(box.ownerHome, 0o700);
  const failed = await box.run(["--undo", "--apply"], { failAt: 1 });
  assert.notEqual(failed.status, 0, "the synthetic undo failure is not hidden");
  assert.equal(statSync(box.ownerHome).mode & 0o777, 0o700, "the owner's home stays closed after failure");
  for (const call of [...undone.calls, ...failed.calls]) {
    if (call.words.includes(box.ownerHome) && basename(call.words[0]) === "chmod") assert.ok(call.words.includes("700"), `undo never reopens the owner's home: ${call.words.join(" ")}`);
  }
});

test("40.3 · apply prepares the confined account, subordinate ids, own runtime, seven deploy keys, six project clones plus voice, and the library and study sign-ins", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"], { input: NEW_CLAUDE_TOKEN });
  succeeded(done, "the confined working environment");
  const text = listed(done.calls);
  assert.ok(named(done, "useradd").some((call) => call.words.includes(POOL_USER) && call.words.some((word) => word === "--system" || /^-[a-zA-Z]*r/.test(word))), `a system pool user: ${text}`);
  assert.ok(box.world().users.includes(POOL_USER), "the pool system account exists after apply");
  assert.ok(box.world().groups.includes(POOL_USER), "the pool user's matching group exists after apply");
  assert.deepEqual(named(done, "usermod").find((call) => call.words.includes("--add-subuids"))?.words, ["usermod", "--add-subuids", "100000-165535", "--add-subgids", "100000-165535", POOL_USER], "the exact subordinate uid and gid ranges are configured");
  assert.ok(text.includes(join(box.nodeDir, "node")), `the discovered Node is installed for the pool: ${text}`);
  const installedNode = join(box.root, "fixed-runtime", "node");
  assert.equal(await readFile(installedNode, "utf8"), await readFile(join(box.nodeDir, "node"), "utf8"), "the fixed runtime contains the selected Node executable");
  assert.ok(statSync(installedNode).mode & 0o111, "the installed Node remains executable");
  assert.ok(text.includes(box.claude), `the discovered Claude executable is installed for the pool: ${text}`);
  assert.match(text, /pnpm/);
  assert.ok(named(done, "cp").some((call) => call.words.includes("-a") && call.words.includes("/opt/storytree-agents/bin") && (call.words.includes(box.nodeDir) || call.words.includes(`${box.nodeDir}/.`))), `the complete Node and Corepack layout is installed: ${text}`);
  assert.deepEqual(named(done, "ln").find((call) => call.words.includes("/opt/storytree-agents/pnpm"))?.words, ["ln", "-s", "-f", "-n", "bin/pnpm", "/opt/storytree-agents/pnpm"], `pnpm links into the complete Corepack layout: ${text}`);
  assert.equal(await readlink(join(box.root, "fixed-runtime", "pnpm")), "bin/pnpm", "the installed pnpm launcher is a symlink into the pool's Node layout");
  assert.equal(await readFile(join(box.root, "fixed-runtime", "bin", "pnpm"), "utf8"), "synthetic pnpm launcher", "the pnpm symlink resolves to the installed launcher");
  assert.equal(named(done, "install").some((call) => call.words.at(-1) === "/opt/storytree-agents/pnpm"), false, `the single pnpm launcher is not dereferenced into place: ${text}`);
  const keys = named(done, "ssh-keygen");
  assert.equal(new Set(keys.map((call) => call.words[call.words.indexOf("-f") + 1])).size, 7, `seven distinct deploy keys: ${text}`);
  const clones = named(done, "git").filter((call) => call.words[1] === "clone");
  assert.equal(clones.length, 7, `six projects and the voice factory are cloned: ${text}`);
  assert.equal(new Set(clones.map((call) => call.words.at(-1))).size, 7, "each clone has its own destination");
  assert.ok(clones.some((call) => call.words.at(-1) === join(box.poolHome, "code", "storytree03")), `the storytree checkout is the pool user's: ${text}`);
  assert.ok(clones.some((call) => call.words.at(-1) === join(box.poolHome, ".storytree", "your-factory")), `the voice factory has its fixed clone: ${text}`);
  const expectedSshConfig = `Host github.com-storytree
  HostName github.com
  User git
  IdentityFile ${box.poolHome}/.ssh/storytree_deploy
  IdentitiesOnly yes
Host github.com-factory
  HostName github.com
  User git
  IdentityFile ${box.poolHome}/.ssh/factory_deploy
  IdentitiesOnly yes
Host github.com-website
  HostName github.com
  User git
  IdentityFile ${box.poolHome}/.ssh/website_deploy
  IdentitiesOnly yes
Host github.com-docflow
  HostName github.com
  User git
  IdentityFile ${box.poolHome}/.ssh/docflow_deploy
  IdentitiesOnly yes
Host github.com-little-forest
  HostName github.com
  User git
  IdentityFile ${box.poolHome}/.ssh/little_forest_deploy
  IdentitiesOnly yes
Host github.com-storytree-bench-slopcode
  HostName github.com
  User git
  IdentityFile ${box.poolHome}/.ssh/storytree-bench-slopcode_deploy
  IdentitiesOnly yes
Host github.com-storytree-bench-lhtb
  HostName github.com
  User git
  IdentityFile ${box.poolHome}/.ssh/storytree-bench-lhtb_deploy
  IdentitiesOnly yes
`;
  const sshConfig = join(box.poolHome, ".ssh", "config");
  assert.equal(await readFile(sshConfig, "utf8"), expectedSshConfig, "all seven SSH aliases select their own deploy key and no other identity");
  assert.equal(statSync(sshConfig).mode & 0o777, 0o600, "the SSH alias configuration is private");
  assert.equal(await readlink(join(box.poolHome, ".storytree", "your-factory", "storytree")), join(box.poolHome, "code", "storytree03"), "the factory clone links to the pool's storytree checkout");
  for (const folder of ["storytree-experiments", "storytree-lanes"]) {
    const work = statSync(join(box.poolHome, folder));
    assert.ok(work.isDirectory(), `${folder} is a real pool work folder`);
    assert.equal(work.mode & 0o777, 0o700, `${folder} is accessible only to the pool user`);
  }
  const roleSql = done.calls.find((call) => basename(call.words[0]) === "psql" && /CREATE ROLE storytree_agents/i.test(call.stdin));
  assert.ok(roleSql, `the owner runs the storytree_agents role mutation: ${text}`);
  const sql = roleSql.stdin;
  const beginAt = sql.search(/BEGIN;/i);
  const panicAt = sql.search(/SET SESSION log_min_error_statement\s*=\s*panic/i);
  const createAt = sql.search(/CREATE ROLE storytree_agents/i);
  const alterAt = sql.search(/ALTER ROLE storytree_agents SET ROLE storytree_library/i);
  const grantAt = sql.search(/GRANT storytree_library TO storytree_agents/i);
  const commitAt = sql.search(/COMMIT;/i);
  assert.equal(beginAt, 0, "the role SQL begins one recorded transaction");
  assert.match(sql, /CREATE ROLE storytree_agents LOGIN/i, "the owner creates an ordinary LOGIN role");
  assert.ok(panicAt > beginAt && createAt > panicAt && grantAt > createAt && alterAt > grantAt && commitAt > alterAt, "session panic logging precedes owner CREATE, GRANT, ALTER ROLE default, and COMMIT");
  assert.equal(/(?:^|;)\s*(?:SET|RESET)\s+ROLE\b/i.test(sql), false, "the superuser owner creates and alters the role without SET ROLE or RESET ROLE");
  const studyRole = join(box.poolHome, "code", "storytree03", "factory", "plugins", "micks-agent-runner", "box", "pool-user", "study-role.mjs");
  const study = done.calls.find((call) => basename(call.words[0]) === "node" && call.words.at(-1) === studyRole);
  assert.deepEqual(study?.words, ["node", "--import", "tsx", studyRole], "study-role generation uses the established TypeScript loader");
  const pgpass = join(box.poolHome, ".pgpass");
  const generatedPassword = (await readFile(join(box.poolHome, ".storytree", "library-host", "postgres-password"), "utf8")).trim();
  const rolePassword = /CREATE ROLE storytree_agents LOGIN PASSWORD '<synthetic-password-sha256:([0-9a-f]{64})>';/.exec(sql);
  assert.ok(rolePassword, "the role SQL records a derived password fingerprint");
  assert.equal(rolePassword[1], createHash("sha256").update(generatedPassword).digest("hex"), "the role SQL uses the exact generated pool password");
  assert.equal(`${done.stdout}\n${done.stderr}\n${sql}`.includes(generatedPassword), false, "role setup never records or prints the raw generated password");
  assert.ok((await readFile(pgpass, "utf8")).includes(`:storytree_agents:${generatedPassword}`), "the standard pgpass contains the generated storytree_agents sign-in");
  assert.equal(statSync(pgpass).mode & 0o777, 0o600, "the standard pgpass is private");
  assert.equal(statSync(join(box.poolHome, ".ssh")).mode & 0o777, 0o700, "the pool ssh folder is private");
  for (const call of keys) {
    const key = call.words[call.words.indexOf("-f") + 1];
    if (key.startsWith(box.root)) assert.equal(statSync(key).mode & 0o777, 0o600, `${key} is private`);
  }
  noSecrets(done);
});

test("40.3 · runtime installation copies each sibling lib, include and share directory that exists beside Node", { skip }, async (t) => {
  const box = await sandbox(t, { runtimeLayout: true });
  const done = await box.run(["--apply"]);
  succeeded(done, "optional sibling runtime layout");
  for (const folder of ["lib", "include", "share"]) {
    assert.ok(named(done, "cp").some((call) => call.words.includes(`${join(box.root, folder)}/.`) && call.words.includes(`/opt/storytree-agents/${folder}`)), `${folder} is copied into the fixed runtime: ${listed(done.calls)}`);
    assert.equal(await readFile(join(box.root, "fixed-runtime", folder, "synthetic-runtime-file"), "utf8"), folder, `the actual ${folder} file arrives in the fixed runtime`);
  }
});

test("40.3 · password-bearing role SQL is fed to psql over stdin without creating an owner-home SQL file", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"]);
  succeeded(done, "role SQL stdin transport");
  const psql = named(done, "psql").find((call) => /CREATE ROLE storytree_agents/i.test(call.stdin));
  assert.ok(psql, `psql receives the role SQL on stdin: ${listed(done.calls)}`);
  assert.equal(psql.runAs, OWNER, "the selected owner runs psql");
  assert.ok(psql.words.includes("ON_ERROR_STOP=1"), "psql stops if the session log setting fails");
  const sqlFile = join(box.ownerHome, ".storytree", ".pool-user-library-role.sql");
  assert.equal(done.calls.some((call) => call.words.includes(sqlFile)), false, `no password-bearing SQL file is created: ${listed(done.calls)}`);
  noSecrets(done);
});

test("40.3 · password-bearing role SQL has no PL/pgSQL DO wrapper that can repeat it in CONTEXT", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"]);
  succeeded(done, "role SQL without PL/pgSQL context");
  const psql = named(done, "psql").find((call) => /CREATE ROLE storytree_agents/i.test(call.stdin));
  assert.ok(psql, `the role SQL is recorded with its password redacted: ${listed(done.calls)}`);
  assert.equal(/\bDO\s+\$/i.test(psql.stdin), false, "password-bearing CREATE and ALTER are not wrapped in PL/pgSQL DO");
  assert.match(psql.stdin, /^\\else$/m, "the psql conditional contains a literal backslash-else line");
  assert.match(psql.stdin, /^\\endif$/m, "the psql conditional contains a literal backslash-endif line");
  assert.equal(psql.stdin.includes(String.fromCharCode(27)), false, "printf escape interpretation introduces no escape byte");
  noSecrets(done);
});

test("40.3 · the study wrapper reads the pool password and asks for storytree_agents_study in the pool's storytree-study service without touching an existing storytree_study sign-in", { skip }, async (t) => {
  const box = await sandbox(t);
  const home = join(box.root, "direct-study-home");
  const password = "synthetic-pool-password-40/%";
  const serviceFile = join(home, ".pg_service.conf");
  await mkdir(join(home, ".storytree", "library-host"), { recursive: true });
  await writeFile(join(home, ".storytree", "library-host", "postgres-password"), `  ${password}\n`);
  const existing = "[storytree-study]\nuser=storytree_study\npassword=keep-the-existing-study-sign-in\n";
  await writeFile(serviceFile, existing);
  const calls = [];
  await studyMain({ home, studyRole: async (options) => { calls.push(options); } });
  assert.equal(calls.length, 1, "the wrapper invokes its studyRole seam once");
  const options = calls[0];
  assert.equal(options?.role, "storytree_agents_study", "the pool gets its own study role");
  assert.equal(options?.service, "storytree-study", "the local service name is stable");
  assert.equal(options?.serviceFile, serviceFile, "the service file belongs to the pool home");
  const url = new URL(options?.url ?? "postgres://invalid");
  assert.equal(url.username, "storytree_agents", "the wrapper signs in as the pool role");
  assert.equal(decodeURIComponent(url.password), password, "the trimmed password reaches only the connection URL");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "5432");
  assert.equal(await readFile(serviceFile, "utf8"), existing, "the wrapper itself never rotates the existing storytree_study service entry");
});
test("40.3 · every doctor --join follows global library settings, storytree_agents role creation and study-role generation", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"]);
  succeeded(done, "doctor join ordering");
  const settingsAt = done.calls.findIndex((call) => call.words.some((word) => word.includes(".storytree/0.3/settings.json")));
  const roleAt = done.calls.findIndex((call) => basename(call.words[0]) === "psql" && /CREATE ROLE storytree_agents/i.test(call.stdin));
  const studyAt = done.calls.findIndex((call) => call.words.some((word) => word.includes("study-role.mjs")));
  const doctors = named(done, "pnpm").filter((call) => call.words.includes("doctor") && call.words.includes("--join"));
  assert.ok(settingsAt >= 0, `global library settings are written: ${listed(done.calls)}`);
  assert.ok(roleAt >= 0, `the storytree_agents role is created: ${listed(done.calls)}`);
  assert.ok(studyAt >= 0, `the study role is generated: ${listed(done.calls)}`);
  assert.equal(doctors.length, 7, `all six projects and the voice factory are joined: ${listed(done.calls)}`);
  for (const doctor of doctors) {
    const doctorAt = done.calls.indexOf(doctor);
    assert.ok(doctorAt > settingsAt, `settings precede ${doctor.words.join(" ")}`);
    assert.ok(doctorAt > roleAt, `role creation precedes ${doctor.words.join(" ")}`);
    assert.ok(doctorAt > studyAt, `study-role generation precedes ${doctor.words.join(" ")}`);
  }
});

test("40.3 · a failed role creation retries psql on rerun and reuses the generated sign-in password", { skip }, async (t) => {
  const control = await sandbox(t);
  const controlDone = await control.run(["--apply"]);
  succeeded(controlDone, "the psql index control");
  const psqlAt = controlDone.calls.findIndex((call) => basename(call.words[0]) === "psql" && /CREATE ROLE storytree_agents/i.test(call.stdin));
  assert.ok(psqlAt >= 0, `the control finds role creation: ${listed(controlDone.calls)}`);
  const box = await sandbox(t);
  const failed = await box.run(["--apply"], { failAt: psqlAt + 1 });
  assert.notEqual(failed.status, 0, `role creation fails: ${failed.stderr}`);
  assert.match(failed.stderr, /synthetic failure/);
  const passwordFile = join(box.poolHome, ".storytree", "library-host", "postgres-password");
  const pendingPasswordFile = `${passwordFile}.new`;
  const generated = await readFile(existsSync(pendingPasswordFile) ? pendingPasswordFile : passwordFile, "utf8");
  const retried = await box.run(["--apply"]);
  succeeded(retried, "role creation retry");
  assert.equal(named(retried, "psql").filter((call) => /CREATE ROLE storytree_agents/i.test(call.stdin)).length, 1, `the retry calls psql again: ${listed(retried.calls)}`);
  assert.ok((await readFile(passwordFile, "utf8")) === generated, "the retry reuses rather than replaces the generated sign-in password");
  noSecrets(failed);
  noSecrets(retried);
});

test("40.3 · rerun preserves existing pool, Claude, library and SSH configuration and credentials and copies no owner engine, cloud or evidence credential", { skip }, async (t) => {
  const box = await sandbox(t, { poolExists: true });
  const settingsFolder = join(box.poolHome, ".storytree");
  const poolSettings = join(settingsFolder, "agent-pool.json");
  const poolSecrets = join(settingsFolder, "secrets.json");
  await mkdir(settingsFolder, { recursive: true });
  await writeFile(poolSettings, JSON.stringify({ lanes: "keep-synthetic-lanes-setting", custom: "keep-me" }));
  await writeFile(poolSecrets, JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN: "keep-synthetic-claude-token", cloud: "keep-synthetic-cloud-token" }));
  const customConfiguration = [
    [join(box.poolHome, ".claude", "settings.json"), "{\"custom\":\"keep-claude-settings\"}\n"],
    [join(settingsFolder, "0.3", "settings.json"), "{\"custom\":\"keep-library-settings\"}\n"],
    [join(box.poolHome, ".ssh", "config"), "Host custom.example.invalid\n  User custom\n"]
  ];
  for (const [path, contents] of customConfiguration) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
  const beforeSettings = await readFile(poolSettings, "utf8");
  const beforeSecrets = await readFile(poolSecrets, "utf8");
  const done = await box.run(["--apply"]);
  succeeded(done, "apply over existing pool configuration");
  assert.equal(await readFile(poolSettings, "utf8"), beforeSettings, "existing non-secret pool settings survive");
  assert.equal(await readFile(poolSecrets, "utf8"), beforeSecrets, "existing generated credentials survive");
  for (const [path, contents] of customConfiguration) assert.ok(await readFile(path, "utf8") === contents, `existing configuration survives apply: ${path}`);
  const pgpass = join(box.poolHome, ".pgpass");
  const beforePgpass = await readFile(pgpass, "utf8");
  assert.equal(statSync(pgpass).mode & 0o777, 0o600, "the standard pgpass starts private");
  const rerun = await box.run(["--apply"]);
  succeeded(rerun, "rerun preserves the standard pgpass");
  assert.ok((await readFile(pgpass, "utf8")) === beforePgpass, "the standard pgpass survives rerun unchanged");
  assert.equal(statSync(pgpass).mode & 0o777, 0o600, "the standard pgpass remains private after rerun");
  for (const [path, contents] of customConfiguration) assert.ok(await readFile(path, "utf8") === contents, `existing configuration survives rerun unchanged: ${path}`);
  noSecrets(rerun);
  for (const call of done.calls) {
    const source = call.words.find((word) => word.startsWith(`${box.ownerHome}/`));
    assert.equal(Boolean(source && call.words.some((word) => /secrets\.json|credentials|uploader\.json|postgres-password|automation\.pem/.test(word))), false, `no existing credential is copied: ${call.words.join(" ")}`);
  }
  noSecrets(done);
});

test("40.4 · apply invokes the fixed helper installer with --node after the pool user exists and before linger, or restarts only that user's manager when linger already ran", { skip }, async (t) => {
  for (const alreadyLingering of [false, true]) {
    const box = await sandbox(t, { poolExists: alreadyLingering, linger: alreadyLingering });
    const done = await box.run(["--apply"]);
    succeeded(done, alreadyLingering ? "apply with linger already enabled" : "apply before enabling linger");
    const calls = done.calls;
    const userAt = calls.findIndex((call) => basename(call.words[0]) === "useradd" && call.words.includes(POOL_USER));
    const helperAt = calls.findIndex((call) => basename(call.words[0]) === "helper-installer");
    assert.ok(helperAt >= 0, `the token helper installer is called: ${listed(calls)}`);
    const helper = calls[helperAt].words;
    for (const [flag, value] of [["--agents", POOL_USER], ["--app-files", box.appFiles]]) assert.ok(helper.includes(flag) && helper.includes(value), `${flag} ${value}: ${helper.join(" ")}`);
    const nodeAt = helper.indexOf("--node");
    assert.ok(nodeAt > 0 && helper[nodeAt + 1].endsWith("/node"), `the helper gets the pool user's installed node: ${helper.join(" ")}`);
    assert.ok(helper.includes("--apply"), `the helper is applied in this sitting: ${helper.join(" ")}`);
    if (!alreadyLingering) {
      assert.ok(userAt >= 0 && userAt < helperAt, `the pool user exists before the helper: ${listed(calls)}`);
      const lingerAt = calls.findIndex((call) => basename(call.words[0]) === "loginctl" && call.words.includes("enable-linger"));
      assert.ok(helperAt < lingerAt, `the helper's group is in place before linger: ${listed(calls)}`);
    } else {
      const restart = calls.find((call) => basename(call.words[0]) === "systemctl" && call.words.some((word) => word === "restart" || word === "try-restart") && call.words.some((word) => /^user@\d+\.service$/.test(word)));
      assert.ok(restart, `an already-running user manager is restarted to see the helper group: ${listed(calls)}`);
      assert.ok(!restart.words.some((word) => word.startsWith("user@") && word !== "user@42001.service"), `only the pool user's manager restarts: ${restart.words.join(" ")}`);
    }
  }
});

test("40.4 · an unexpected loginctl show-user error fails closed before any mutation", { skip }, async (t) => {
  for (const apply of [false, true]) {
    const box = await sandbox(t, { poolExists: true, lingerError: "synthetic systemd linger query failure" });
    const done = await box.run(apply ? ["--apply"] : []);
    assert.notEqual(done.status, 0, "the unexpected linger error is not treated as Linger=no");
    assert.match(done.stderr, /synthetic systemd linger query failure/);
    assert.match(done.stderr, /cannot read the pool user's linger state/);
    assert.equal(done.calls.filter((call) => !(basename(call.words[0]) === "loginctl" && call.words.includes("show-user"))).length, 0, `only the read-only linger query ran: ${listed(done.calls)}`);
  }
});

test("40.4 · a successful Linger=no response enables that pool user's linger without restarting its user manager", { skip }, async (t) => {
  const box = await sandbox(t, { poolExists: true, lingerNo: true });
  const done = await box.run(["--apply"]);
  succeeded(done, "an existing pool user with a successful Linger=no response");
  assert.ok(named(done, "loginctl").some((call) => call.words.includes("enable-linger") && call.words.includes(POOL_USER)), `Linger=no leads to enable-linger: ${listed(done.calls)}`);
  assert.equal(named(done, "systemctl").some((call) => call.words.includes("restart") && call.words.some((word) => /^user@\d+\.service$/.test(word))), false, "a user manager is not restarted when linger was not already enabled");
});

test("40.4 · rootless Docker setup and info run as the pool user with that user's runtime, Docker socket and session bus", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"]);
  succeeded(done, "rootless Docker setup");
  const setup = named(done, "dockerd-rootless-setuptool.sh").find((call) => call.words.includes("install"));
  const docker = named(done, "docker").find((call) => call.words.includes("info"));
  assert.ok(setup, `rootless Docker setup is invoked: ${listed(done.calls)}`);
  assert.ok(docker, `docker info is invoked: ${listed(done.calls)}`);
  for (const call of [setup, docker]) {
    assert.equal(call.runAs, POOL_USER, `Docker does not run as root: ${call.words.join(" ")}`);
    assert.equal(call.environment.XDG_RUNTIME_DIR, "/run/user/42001", "the pool user's actual runtime directory is used");
    assert.equal(call.environment.DOCKER_HOST, "unix:///run/user/42001/docker.sock", "Docker uses the pool user's rootless socket");
    assert.equal(call.environment.DBUS_SESSION_BUS_ADDRESS, "unix:path=/run/user/42001/bus", "the rootless setup uses the pool user's session bus");
  }
});

test("40.1 · a rootless Docker setup tool without docker refuses before account, runtime, key, clone, helper or linger mutation", { skip }, async (t) => {
  const box = await sandbox(t, { missingDocker: true });
  const before = await box.snapshot();
  const done = await box.run(["--apply"], { pathOnly: true });
  assert.notEqual(done.status, 0, "the incomplete Docker installation is refused");
  assert.match(done.stderr, /docker is required when dockerd-rootless-setuptool\.sh is installed/);
  assert.ok(JSON.stringify(await box.snapshot()) === JSON.stringify(before), "the incomplete Docker prerequisite is refused before any setup-owned file changes");
  assert.equal(named(done, "useradd").length + named(done, "usermod").length, 0, "the pool account and subordinate ids are not changed");
  assert.equal(named(done, "loginctl").filter((call) => call.words.includes("enable-linger")).length, 0, "linger is not changed");
  assert.equal(named(done, "dockerd-rootless-setuptool.sh").length, 0, "rootless setup does not run without docker");
  assert.equal(named(done, "docker").length, 0, "docker info is not attempted");
});

test("40.4 · lanes and repository unit configuration are written before any enabled receipt unit, while every old and new pool service, dispatcher, watcher and agent timer stays stopped", { skip }, async (t) => {
  const box = await sandbox(t);
  const dry = await box.dry([], { realHelper: true });
  succeeded(dry, "the default fixed-helper dry run");
  assert.ok(dry.stdout.includes(join(PLUGIN, "box", "token-helper", "install.sh")), `with no recording override the fixed helper installer is named: ${dry.stdout}`);
  const done = await box.run(["--apply"]);
  succeeded(done, "apply with repository units installed disabled");
  const text = listed(done.calls);
  assert.ok(text.includes("agent-pool.json") && text.includes("lanes"), `the pool configuration including lanes is written: ${text}\n${done.stdout}`);
  const lanes = JSON.parse(await readFile(join(box.poolHome, ".storytree", "agent-pool.json"), "utf8"));
  const expectedLanes = JSON.parse(await readFile(join(PLUGIN, "box", "agent-pool.json"), "utf8"));
  assert.deepEqual(lanes, expectedLanes, "the actual lanes file is the repository pool configuration");
  const configAt = done.calls.findIndex((call) => call.words.some((word) => word.includes("agent-pool.json")));
  const firstStartAt = done.calls.findIndex((call) => basename(call.words[0]) === "systemctl" && call.words.some((word) => ["start", "restart", "reload-or-restart", "enable"].includes(word)));
  assert.ok(configAt >= 0, `the settings command is recorded: ${text}`);
  assert.ok(firstStartAt >= 0, `a fixed helper or receipt unit is started: ${text}`);
  assert.ok(configAt < firstStartAt, `all pool configuration exists before the first unit starts: ${text}`);
  const checkout = join(PLUGIN, "..", "..", "..");
  const units = [
    ["factory-health.service", join(checkout, "packages", "repo-checks", "box", "factory-health.service")],
    ["factory-health.timer", join(checkout, "packages", "repo-checks", "box", "factory-health.timer")],
    ["session-manager.service", join(checkout, "factory", "plugins", "session-manager", "box", "session-manager.service")],
    ["session-manager.timer", join(checkout, "factory", "plugins", "session-manager", "box", "session-manager.timer")],
    ["bench-sweep.service", join(checkout, "factory", "plugins", "experiments", "box", "bench-sweep.service")],
    ["bench-sweep.timer", join(checkout, "factory", "plugins", "experiments", "box", "bench-sweep.timer")]
  ];
  for (const [unit, source] of units) {
    const installed = join(box.poolHome, ".config", "systemd", "user", unit);
    assert.equal(await readFile(installed, "utf8"), await readFile(source, "utf8"), `${unit} is installed with the repository unit's exact content`);
  }
  for (const call of named(done, "systemctl")) {
    const words = call.words.join(" ");
    if (/dispatcher|watcher|service-host|storytree-agent|factory-health|session-manager|bench-sweep/.test(words)) {
      assert.equal(/(^|\s)(start|restart|reload-or-restart|enable)(\s|$)/.test(words) && !/user@\d+\.service/.test(words), false, `no repository pool unit is started or enabled in sitting one: ${words}`);
    }
  }
  const forbidden = done.stdout + text;
  assert.equal(/storytree\s+services\s+install/.test(forbidden), false, "the generated service installer is not called");
  assert.ok(!/systemctl[^\n]*(?:start|enable)[^\n]*(?:postgresql|micks-agent-runner|dispatcher|watcher)/.test(forbidden), `neither postgres nor the running pool is reconfigured: ${forbidden}`);
});

test("40.5 · setup gives the selected owner the receipt destination, exports before closing the owner's home and sets STORYTREE_LIBRARY_BACKUPS", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"]);
  succeeded(done, "receipt export and confinement");
  const receiptDirectory = named(done, "install").find((call) => call.words.includes("-d") && call.words.includes(box.exportDest));
  assert.ok(receiptDirectory, `the receipt destination is installed: ${listed(done.calls)}`);
  assert.equal(receiptDirectory.words[receiptDirectory.words.indexOf("-o") + 1], OWNER, "the selected owner owns the receipt destination");
  assert.equal(receiptDirectory.words[receiptDirectory.words.indexOf("-g") + 1], OWNER, "the selected owner's group owns the receipt destination");
  assert.ok(receiptDirectory.words.includes("0755"), `the receipt destination keeps its bounded mode: ${receiptDirectory.words.join(" ")}`);
  const exportAt = done.calls.findIndex((call) => call.runAs === OWNER && call.words[0] === join(box.nodeDir, "node") && call.words[1] === EXPORTER && call.words[2] === box.backupSource && call.words[3] === box.exportDest);
  const closeAt = done.calls.findIndex((call) => basename(call.words[0]) === "chmod" && call.words.includes(box.ownerHome) && call.words.includes("700"));
  assert.ok(exportAt >= 0, `the fixed exporter runs: ${listed(done.calls)}`);
  assert.ok(closeAt > exportAt, `the export is proved before the owner's home closes: ${listed(done.calls)}`);
  assert.equal(statSync(box.ownerHome).mode & 0o777, 0o700, "the finished setup leaves the owner's home closed to group and other users");
  const configuration = `${done.stdout}\n${listed(done.calls)}`;
  const receiptsConfiguration = await readFile(join(box.poolHome, ".config", "systemd", "user", "factory-health.service.d", "library-backup-receipts.conf"), "utf8");
  assert.equal(receiptsConfiguration, `[Service]\nEnvironment=STORYTREE_LIBRARY_BACKUPS=${box.exportDest}\n`, "factory-health receives the exact exported receipt destination");
  assert.ok(configuration.includes("factory-health"), `the setting belongs to factory-health: ${configuration}`);
});

test("40.1 · default paths select the owner's backups and pool configuration and print the fixed receipt and systemd destinations, while apply uses the fixed helper destination", { skip }, async (t) => {
  const dryBox = await sandbox(t);
  const dry = await dryBox.dry([], { defaultReceipts: true, defaultSystemd: true });
  succeeded(dry, "dry run with fixed default receipt and systemd destinations");
  assert.equal(dry.unchanged, true, "the default-path dry run preserves fixture files");
  const defaultReceipts = "/var/lib/storytree-library-backup-receipts";
  const defaultSystemd = "/etc/systemd/system";
  const plan = printedPlan(dry.stdout);
  assert.ok(plan.some((words) => words[0] === "install" && words.includes("-d") && words.at(-1) === defaultReceipts), `the fixed default receipt destination is printed: ${dry.stdout}`);
  assert.ok(plan.some((words) => words[0] === join(dryBox.nodeDir, "node") && words.includes(join(defaultSystemd, "storytree-library-backup-status.service")) && words.at(-1) === defaultReceipts), `the backup service receives both fixed defaults: ${dry.stdout}`);
  assert.ok(plan.some((words) => words[0] === "install" && words.at(-1) === join(defaultSystemd, "storytree-library-backup-status.timer")), `the timer uses the default systemd directory: ${dry.stdout}`);
  noSecrets(dry);

  const box = await sandbox(t);
  const ownerPool = JSON.stringify({ lanes: "synthetic-owner-lanes-40", selected: "owner-default" });
  await writeFile(join(box.ownerHome, ".storytree", "agent-pool.json"), ownerPool);
  const defaultBackups = join(box.ownerHome, "storytree-lanes", "library-backups");
  const id = "20270101T010203004Z-deadbeef";
  const receipt = join(defaultBackups, id);
  const manifest = JSON.stringify({ databases: [{ name: "storytree-activity" }] });
  await mkdir(receipt, { recursive: true });
  await writeFile(join(receipt, "manifest.json"), manifest);
  await writeFile(join(receipt, "uploaded.json"), JSON.stringify({ at: "2027-01-01T01:02:03.004Z" }));
  const done = await box.run(["--apply"], { defaultBackupSource: true, defaultHelperCopy: true });
  succeeded(done, "apply with owner backup and pool defaults and the fixed helper destination");
  assert.equal(await readFile(join(box.poolHome, ".storytree", "agent-pool.json"), "utf8"), ownerPool, "the owner's agent-pool.json wins over the plugin fallback");
  assert.equal(await readFile(join(box.exportDest, id, "manifest.json"), "utf8"), manifest, "the owner's default backup folder supplies the exported receipt");
  assert.equal(await readFile(join(box.defaultHelperCopy, "install.json"), "utf8"), "synthetic fixed helper copy", "the helper's fixed default destination receives the actual copy");
  assert.equal(named(done, "helper-installer")[0]?.environment.STORYTREE_POOL_USER_HELPER_COPY, undefined, "no helper-copy override replaces the fixed default");
  noSecrets(done);
});

test("40.6 · setup installs the owner launcher root-owned and not agent-writable at /usr/local/bin/storytree-agent", { skip }, async (t) => {
  const box = await sandbox(t);
  const done = await box.run(["--apply"]);
  succeeded(done, "owner launcher installation");
  const installed = named(done, "install").find((call) => call.words.includes("/usr/local/bin/storytree-agent"));
  assert.ok(installed, `the simple command is installed: ${listed(done.calls)}`);
  assert.ok(installed.words.some((word) => word === "-o" || word === "-oroot") && installed.words.includes("root"), `the launcher is root-owned: ${installed.words.join(" ")}`);
  const modeAt = installed.words.findIndex((word) => word === "-m" || /^-m[0-7]{3,4}$/.test(word));
  assert.ok(modeAt >= 0, `the launcher has an explicit mode: ${installed.words.join(" ")}`);
  const mode = installed.words[modeAt] === "-m" ? installed.words[modeAt + 1] : installed.words[modeAt].slice(2);
  assert.equal(Number.parseInt(mode, 8) & 0o022, 0, "neither the group nor others can change the root-owned launcher");
  for (const call of done.calls) if (call.words.includes("/usr/local/bin/storytree-agent")) assert.equal(/(?:^|\s)(?:777|766|757|666|646|636)(?:\s|$)/.test(call.words.join(" ")), false, `no later command makes the launcher writable: ${call.words.join(" ")}`);
});
