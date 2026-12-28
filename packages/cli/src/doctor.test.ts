import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { probeProcess, readProcess, type ProcessIdentity } from "@storytree/session-management/processes";
import { removeTemp, waitUntil } from "@storytree/test-waits";
import { BuiltCommand, dropTestProjects, inWorld, placeHandoff, placeTestServer, storytree, testServerDataDir, uniqueProjectName, type World } from "./testing/cli.js";

const STUB_APP = fileURLToPath(new URL("./testing/stub-app.mjs", import.meta.url));
const FROM_CHECKOUT = fileURLToPath(new URL("./bins/storytree.ts", import.meta.url));
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

const command = new BuiltCommand();
let ghFolder: string;
let developerFolder: string;

before(async () => {
  await command.build();
  writeFileSync(path.join(command.dir, "storytree-hook.mjs"), "// a stand-in for storytree's hook: the doctor only registers it\n");
  ghFolder = mkdtempSync(path.join(tmpdir(), "storytree-cli-gh-"));
  const gh = path.join(ghFolder, process.platform === "win32" ? "gh.exe" : "gh");
  if (process.platform === "win32") {
    try {
      linkSync(process.execPath, gh);
    } catch {
      copyFileSync(process.execPath, gh);
    }
  } else {
    symlinkSync(process.execPath, gh);
  }
  developerFolder = mkdtempSync(path.join(tmpdir(), "storytree-cli-developer-"));
  if (process.platform === "win32") {
    writeFileSync(path.join(developerFolder, "claude.cmd"), "@echo off\r\ntype nul > \"%CLAUDE_CONFIG_DIR%\\.claude.json.tmp.%RANDOM%%RANDOM%\"\r\nexit /b 0\r\n");
  } else {
    writeFileSync(path.join(developerFolder, "claude"), "#!/bin/sh\n: > \"$CLAUDE_CONFIG_DIR/.claude.json.tmp.$$\"\nexit 0\n");
    chmodSync(path.join(developerFolder, "claude"), 0o755);
  }
});

after(async () => {
  command.remove();
  await removeTemp(ghFolder);
  await removeTemp(developerFolder);
});

interface User {
  readonly home: string;
  readonly env: Record<string, string>;
}

function aUser(world: World): User {
  const home = path.join(path.dirname(world.folder), "user");
  const bin = path.join(home, "bin");
  const claude = path.join(home, ".claude");
  const codex = path.join(home, ".codex");
  for (const folder of [bin, claude, codex]) mkdirSync(folder, { recursive: true });
  agentCli(bin, "claude", ["--version", "auth status"]);
  agentCli(bin, "codex", ["--version", "login status"]);
  agentCli(bin, "cursor-agent", []);
  agentCli(bin, "pi", []);
  const env = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: claude,
    CODEX_HOME: codex,
    PATH: [ghFolder, bin, developerFolder, process.env.PATH ?? process.env.Path ?? ""].join(path.delimiter),
  };
  return { home, env };
}

function agentCli(bin: string, name: string, answers: readonly string[]): void {
  if (process.platform === "win32") {
    const cases = answers.map((args) => `if "%*"=="${args}" exit /b 0`);
    writeFileSync(path.join(bin, `${name}.cmd`), `@echo off\r\n${cases.join("\r\n")}\r\nexit /b 1\r\n`);
  } else {
    const cases = answers.map((args) => `if [ "$*" = "${args}" ]; then exit 0; fi`);
    writeFileSync(path.join(bin, name), `#!/bin/sh\n${cases.join("\n")}\nexit 1\n`);
    chmodSync(path.join(bin, name), 0o755);
  }
}

function snapshot(...folders: string[]): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (folder: string): void => {
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name);
      if (statSync(file).isDirectory()) walk(file);
      else files[file] = readFileSync(file, "utf8");
    }
  };
  for (const folder of folders) walk(folder);
  return files;
}

for (const interrupted of [false, true]) test(`app-setup 8.50 with storytree closed, it opens it; its test stand-in ends after ${interrupted ? "interruption" : "completion"}`, async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    const closedHome = world.stoppedHome;
    const dataDir = path.join(closedHome, "pgdata");
    await placeHandoff(dataDir);
    const owner = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "-e", `
      import { writeFileSync } from "node:fs";
      import { storytree } from ${JSON.stringify(new URL("./testing/cli.ts", import.meta.url).href)};
      const { script, stub, dataDir, server, options, parent } = JSON.parse(process.argv[1]);
      setInterval(() => { try { process.kill(parent, 0); } catch { process.exit(); } }, 250);
      process.on("message", () => process.exit());
      writeFileSync(options.home + "/app.json", JSON.stringify({ command: process.execPath, args: [stub, dataDir, server, String(process.pid)] }));
      process.send(await storytree(script, ["doctor"], options));
    `, JSON.stringify({ script: command.script, stub: STUB_APP, dataDir, server: testServerDataDir(),
      options: { cwd: world.folder, home: closedHome, env: user.env }, parent: process.pid })], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
    let stderr = "";
    owner.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const ownerExited = once(owner, "exit");
    let app: ProcessIdentity | undefined;
    try {
      const [ran] = await Promise.race([
        once(owner, "message"),
        ownerExited.then(() => { throw new Error(`Doctor test owner exited before its result: ${stderr}`); }),
      ]);

      assert.equal(ran.code, 0, ran.stderr);
      assert.match(ran.stdout, /storytree was closed, so it has been opened/);
      const { pid } = JSON.parse(readFileSync(`${dataDir}.owner.json`, "utf8")) as { pid: number };
      const reading = await readProcess(pid);
      assert.equal(reading.state, "live", "storytree is running after the doctor command exits");
      if (reading.state !== "live") throw new Error("the stand-in did not stay alive");
      app = reading.identity;

      if (interrupted) owner.kill("SIGKILL");
      else owner.send("done");
      await ownerExited;
      await appEnded(app);
      assert.equal(existsSync(closedHome), false, "the stand-in removed its disposable home");
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill("SIGKILL");
      await ownerExited;
      if (app === undefined && existsSync(`${dataDir}.owner.json`)) {
        const reading = await readProcess(JSON.parse(readFileSync(`${dataDir}.owner.json`, "utf8")).pid);
        if (reading.state === "live") app = reading.identity;
      }
      if (app !== undefined && (await probeProcess(app)).state === "live") {
        process.kill(app.pid, "SIGKILL");
        await appEnded(app);
      }
    }
  });
});

async function appEnded(app: ProcessIdentity): Promise<void> {
  await waitUntil(async () => (await probeProcess(app)).state === "gone", 5_000, "the Doctor app stand-in to end with its test owner");
}

test("app-setup 8.51 with `gh` signed out, it notes what gh is for and names no fix for it", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);

    const ran = await world.run(["doctor"], user.env);

    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /gh command is not (signed in|installed)\. storytree works without it/);
    assert.doesNotMatch(ran.stdout, /gh auth login/);
  });
});

test("app-setup 8.52 in a folder that is not a project, it creates nothing unless told to", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    const before = snapshot(world.elsewhere);

    const asked = await storytree(command.script, ["doctor"], { cwd: world.elsewhere, home: world.home, env: user.env });

    assert.equal(asked.code, 0, asked.stderr);
    assert.match(asked.stdout, /not a storytree project/);
    assert.match(asked.stdout, /storytree doctor --set-up /);
    assert.deepEqual(snapshot(world.elsewhere), before);

    const project = uniqueProjectName();
    try {
      const told = await storytree(command.script, ["doctor", "--set-up", project], { cwd: world.elsewhere, home: world.home, env: user.env });
      assert.equal(told.code, 0, told.stderr);
      assert.equal(JSON.parse(readFileSync(path.join(world.elsewhere, ".storytree", "project.json"), "utf8")).project, project);
      assert.match(told.stdout, /Commit the \.storytree folder: git worktrees and fresh clones/, "it says to commit the folder, and why");
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("1.16 a folder whose marker names a project, unapproved on this machine, is refused a read and a write until `doctor --join` approves it", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    writeFileSync(path.join(world.elsewhere, ".storytree.json"), `${JSON.stringify({ project: world.project })}\n`);
    const home = path.join(path.dirname(world.folder), "other-machine");
    mkdirSync(home, { recursive: true });
    await placeTestServer(path.join(home, "pgdata"));
    const run = (args: readonly string[]) => storytree(command.script, args, { cwd: world.elsewhere, home, env: user.env });
    const write = ["library", "new", "definition", "--term", "Mailer", "--meaning", "Sends the mail.", "--project", world.project];

    for (const args of [["arc", "list"], write]) {
      const refused = await run(args);
      assert.equal(refused.code, 1, refused.stdout);
      assert.ok(refused.stderr.includes(`storytree doctor --join ${world.project}`), refused.stderr);
    }
    assert.equal((await (await world.library()).search("Mailer")).length, 0, "the refused write wrote nothing");
    const told = await run(["doctor"]);
    assert.match(told.stdout, /not approved/);

    const joined = await run(["doctor", "--join", world.project]);
    assert.equal(joined.code, 0, joined.stderr);
    const listed = await run(["arc", "list"]);
    assert.equal(listed.code, 0, listed.stderr);
    const wrote = await run(write);
    assert.equal(wrote.code, 0, wrote.stderr);
  });
});

test("app-setup 8.42 in a folder whose marker names a project this computer's library lacks, the doctor says so, never \"not approved\", and offers --set-up, which sets the folder up here, replacing the marker", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    const project = uniqueProjectName();
    writeFileSync(path.join(world.elsewhere, ".storytree.json"), `${JSON.stringify({ project, identity: "19697429" })}\n`);
    const run = (args: readonly string[]) => storytree(command.script, args, { cwd: world.elsewhere, home: world.home, env: user.env });
    try {
      const told = await run(["doctor"]);
      assert.equal(told.code, 0, told.stderr);
      assert.ok(told.stdout.includes(`this computer's library has no project "${project}"`), told.stdout);
      assert.doesNotMatch(told.stdout, /not approved/);
      assert.ok(told.stdout.includes(`storytree doctor --set-up ${project}`), told.stdout);

      const setUp = await run(["doctor", "--set-up", project]);
      assert.equal(setUp.code, 0, setUp.stderr);
      assert.equal(JSON.parse(readFileSync(path.join(world.elsewhere, ".storytree", "project.json"), "utf8")).project, project);
      assert.equal(existsSync(path.join(world.elsewhere, ".storytree.json")), false, "the old marker is replaced");
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("app-setup 8.44 `doctor --set-up` on a folder whose code is only in languages the map cannot read says so, naming them and what still works", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    writeFileSync(path.join(world.elsewhere, "main.go"), "package main\n");
    const project = uniqueProjectName();
    try {
      const told = await storytree(command.script, ["doctor", "--set-up", project], { cwd: world.elsewhere, home: world.home, env: user.env });
      assert.equal(told.code, 0, told.stderr);
      assert.match(told.stdout, /storytree's map reads JavaScript, TypeScript and Python, and this folder's code is in Go, so the map will not draw that code: planning by hand still works, and so does health from what the agent reports\./);
    } finally {
      await dropTestProjects([project]);
    }
  });
});

test("app-setup 8.45 the doctor names each plugin in this computer's factory that no part setting names, with the command that names it, and none the setting names", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    const plugin = (name: string, manifest: Record<string, unknown>) => {
      mkdirSync(path.join(world.home, "your-factory", "plugins", name), { recursive: true });
      writeFileSync(path.join(world.home, "your-factory", "plugins", name, "package.json"), JSON.stringify({ name, storytree: { interface: 1, verbs: [{ from: "./verbs", export: "PLUGIN_FAMILIES" }], ...manifest } }));
    };
    plugin("micks-dev-loop", {});
    plugin("my-runner", { for: "agent-pool" });
    plugin("ci-health", {});
    writeFileSync(path.join(world.home, "settings.json"), JSON.stringify({ "stand-ins": { "ci-health": "ci-health" } }));

    const ran = await world.run(["doctor"], user.env);

    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /micks-dev-loop.*`storytree settings set module micks-dev-loop plugin micks-dev-loop`/);
    assert.match(ran.stdout, /my-runner.*`storytree settings set module agent-pool plugin my-runner`/);
    assert.doesNotMatch(ran.stdout, /ci-health/);
    const fromCheckout = await storytree(FROM_CHECKOUT, ["doctor"], { cwd: world.folder, home: world.home, env: { ...user.env, NODE_OPTIONS: `--import ${TSX}` } });
    assert.equal(fromCheckout.code, 0, fromCheckout.stderr);
    for (const told of [ran, fromCheckout]) {
      assert.deepEqual(told.stdout.match(/`storytree settings set module \S+ plugin \S+`/g), [
        "`storytree settings set module micks-dev-loop plugin micks-dev-loop`",
        "`storytree settings set module agent-pool plugin my-runner`",
      ], told.stdout);
    }
  });
});

test("app-setup 8.54 with Codex's hooks registered and none of them run yet, it names the one step that lets Codex run them (Session management 8.16)", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    const other = path.join(user.home, "older", "storytree-hook.mjs");
    writeFileSync(path.join(user.home, ".codex", "hooks.json"), `${JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `node ${other} codex` }] }] } }, null, 2)}\n`);

    const ran = await world.run(["doctor", "--repair"], user.env);

    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /Codex has storytree's hooks but has not run one yet[^\n]*Fix: In Codex, type \/hooks/);
  });
});

test("app-setup 8.53 a second run changes nothing", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    const env = { ...user.env, CLAUDECODE: "1" };
    const first = await world.run(["doctor", "--repair"], env);
    assert.equal(first.code, 0, first.stderr);
    assert.ok(existsSync(path.join(user.home, ".claude", "settings.json")), `the first run registered storytree's hooks:\n${first.stdout}`);
    const after = snapshot(user.home, world.folder);

    const second = await world.run(["doctor", "--repair"], env);

    assert.equal(second.code, 0, second.stderr);
    assert.deepEqual(snapshot(user.home, world.folder), after);
  });
});

test("app-setup 8.55 run plain, the doctor leaves another build's hooks in an agent's settings as they are and names --repair; --repair registers storytree's", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    const other = path.join(user.home, "older", "storytree-hook.mjs");
    const codexHooks = path.join(user.home, ".codex", "hooks.json");
    writeFileSync(codexHooks, `${JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `node ${other} codex` }] }] } }, null, 2)}\n`);
    const before = snapshot(user.home);

    const looked = await world.run(["doctor"], user.env);

    assert.equal(looked.code, 0, looked.stderr);
    assert.deepEqual(snapshot(user.home), before, `the plain doctor changed an agent's files:\n${looked.stdout}`);
    assert.ok(looked.stdout.includes(`Hooks for Codex: another build's hooks, which run ${other}; left as they are (\`storytree doctor --repair\` registers storytree's).`), looked.stdout);
    assert.match(looked.stdout, /Hooks for Claude Code: none, since it is not connected to storytree \(Help → Connect Claude Code in the app, or `storytree setup connect --claude`, connects it\)/);

    const repaired = await world.run(["doctor", "--repair"], user.env);

    assert.equal(repaired.code, 0, repaired.stderr);
    assert.match(repaired.stdout, /Hooks for Codex: registered now, replacing another build's hooks/);
    const registered = readFileSync(codexHooks, "utf8");
    assert.ok(registered.includes(JSON.stringify(path.join(command.dir, "storytree-hook.mjs")).slice(1, -1)), registered);
    assert.ok(!registered.includes(JSON.stringify(other).slice(1, -1)), registered);
  });
});

test("app-setup 8.57 run from a Claude Code session's shell, the doctor counts Claude Code signed in, though `claude auth status` there answers signed out (a CLAUDE_CODE_OAUTH_TOKEN sign-in Claude Code strips from its tools' shells)", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);
    agentCli(path.join(user.home, "bin"), "claude", ["--version"]);

    const plain = await world.run(["doctor"], user.env);
    assert.match(plain.stdout, /Claude Code is installed and not signed in/, "outside a session, the ask is believed");

    const asked = await world.run(["doctor"], { ...user.env, CLAUDECODE: "1" });

    assert.equal(asked.code, 0, asked.stderr);
    assert.match(asked.stdout, /Claude Code is installed and signed in/);
    assert.doesNotMatch(asked.stdout, /claude auth login/);
  });
});

test("app-setup 8.56 the doctor's exit code matches what it prints: 0 with its answer and nothing on standard error, 2 with the misuse it names", async () => {
  await inWorld(command, async (world) => {
    const user = aUser(world);

    const answered = await world.run(["doctor"], user.env);

    assert.equal(answered.code, 0, answered.stderr);
    assert.match(answered.stdout, /storytree is running/);
    assert.equal(answered.stderr, "");

    const misused = await world.run(["doctor", "--repiar"], user.env);

    assert.equal(misused.code, 2, misused.stdout);
    assert.match(misused.stderr, /--repiar/);
  });
});
