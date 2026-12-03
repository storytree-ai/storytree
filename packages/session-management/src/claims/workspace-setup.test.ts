// Capability 5 · Claims
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "@storytree/project-and-caller/testing/folders";
import { makeWorkspace, readClaims, release } from "./index.js";
import * as workspace from "./workspace.js";
import { sessionTools, type ToolCall } from "../tools.js";
import { WORKSPACE_FAMILIES } from "./verbs.js";
import { teardownState } from "./worktree-setup.js";
import { readSetupApproval, setSetupApproval } from "@storytree/project-and-caller";
import { WORDS, withWorld } from "../testing/workspace-world.js";

function localSetup(site: string, setup: unknown, ignored: readonly string[] = []): void {
  mkdirSync(path.join(site, ".storytree"), { recursive: true });
  writeFileSync(path.join(site, ".storytree", "worktree.local.json"), typeof setup === "string" ? setup : JSON.stringify(setup));
  writeFileSync(path.join(site, ".git", "info", "exclude"), [".storytree/", ...ignored].join("\n") + "\n");
}

test("19.1 · a workspace made in a project whose untracked `.storytree/worktree.local.json` names setup commands, files to copy and folders to share runs each command in the new worktree, copies each file or folder from the main checkout and shares each folder, and its answer reports each step", async () => {
  await withWorld(async ({ site, park, as }) => {
    writeFileSync(path.join(site, ".env"), "SECRET=1\n");
    mkdirSync(path.join(site, "config", "local"), { recursive: true });
    writeFileSync(path.join(site, "config", "local", "keys.txt"), "keys\n");
    mkdirSync(path.join(site, "models"));
    writeFileSync(path.join(site, "models", "big.bin"), "weights\n");
    localSetup(site, { copy: [".env", "config/local"], share: ["models"], setup: ["node -e \"require('fs').writeFileSync('installed.txt', require('fs').readFileSync('.env', 'utf8'))\""] }, [".env", "config/local/", "models/", "installed.txt"]);

    const made = await makeWorkspace(as("A"), await park("email form"), "building the email form");

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.equal(readFileSync(path.join(made.folder, ".env"), "utf8"), "SECRET=1\n", "the file is copied");
    assert.equal(readFileSync(path.join(made.folder, "config", "local", "keys.txt"), "utf8"), "keys\n", "the folder is copied");
    assert.equal(realpathSync(path.join(made.folder, "models")), realpathSync(path.join(site, "models")), "the folder is shared, not copied");
    assert.equal(readFileSync(path.join(made.folder, "installed.txt"), "utf8"), "SECRET=1\n", "the command ran in the worktree, after the copies");
    assert.deepEqual(made.setup, {
      file: ".storytree/worktree.local.json",
      steps: [
        { kind: "copy", what: ".env", ok: true },
        { kind: "copy", what: "config/local", ok: true },
        { kind: "share", what: "models", ok: true },
        { kind: "run", what: "node -e \"require('fs').writeFileSync('installed.txt', require('fs').readFileSync('.env', 'utf8'))\"", ok: true },
      ],
    });
  });
});

test("19.2 · a setup step that fails (a command exiting non-zero, a path with `..`, an absolute path or a link leading out of the repository, a path git does not ignore, a missing source, a copy over the cap, or a local file git tracks or cannot parse) is reported naming why, the rest still run, and the claim and the worktree are kept", async () => {
  await withWorld(async ({ dir, log, project, site, park, as }) => {
    writeFileSync(path.join(dir, "outside.txt"), "not the repository's\n");
    mkdirSync(path.join(dir, "outside"));
    symlinkSync(path.join(dir, "outside"), path.join(site, "escape"), "junction");
    writeFileSync(path.join(site, "plain.txt"), "not ignored\n");
    writeFileSync(path.join(site, "huge.bin"), Buffer.alloc(100));
    localSetup(site, {
      copy: ["../outside.txt", path.join(dir, "outside.txt"), "escape", "plain.txt", "missing.env", "huge.bin"],
      setup: ["node -e \"console.error('install broke'); process.exit(3)\"", "node -e \"require('fs').writeFileSync('after.txt', 'ran')\""],
    }, ["escape", "missing.env", "huge.bin", "after.txt"]);
    const increment = await park("email form");

    const made = await makeWorkspace(as("A"), increment, "building the email form", {}, { setupLimits: { copyBytes: 50 } });

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    const why = Object.fromEntries((made.setup?.steps ?? []).map((step) => [step.what, step.ok ? "ok" : step.why]));
    assert.match(why["../outside.txt"] ?? "", /`\.\.`/);
    assert.match(why[path.join(dir, "outside.txt")] ?? "", /absolute/);
    assert.match(why["escape"] ?? "", /out of the repository/);
    assert.match(why["plain.txt"] ?? "", /does not ignore/);
    assert.match(why["missing.env"] ?? "", /nothing there/);
    assert.match(why["huge.bin"] ?? "", /cap/);
    assert.match(why["node -e \"console.error('install broke'); process.exit(3)\""] ?? "", /exited 3: install broke/);
    assert.equal(why["node -e \"require('fs').writeFileSync('after.txt', 'ran')\""], "ok", "the next command still ran");
    assert.ok(existsSync(path.join(made.folder, "after.txt")));
    for (const name of ["outside.txt", "escape", "plain.txt", "huge.bin"]) assert.ok(!existsSync(path.join(made.folder, name)), `${name} is not copied`);
    assert.equal(readFileSync(path.join(made.folder, "README.md"), "utf8").replace(/\r\n/g, "\n"), "site\n", "the worktree is kept");
    assert.deepEqual((await readClaims(log, project)).map(({ increment, branch }) => ({ increment, branch })), [{ increment, branch: made.branch }], "the claim is kept");

    localSetup(site, "{ not json");
    const unparsed = await makeWorkspace(as("A"), await park("reset"), "building the reset");
    assert.ok(unparsed.ok && unparsed.status === "ready", JSON.stringify(unparsed));
    assert.equal(unparsed.setup?.steps.length, 1);
    assert.match(unparsed.setup?.steps[0]?.why ?? "", /cannot be read/);

    localSetup(site, { setup: ["node -e \"require('fs').writeFileSync('tracked-ran.txt', '')\""] });
    writeFileSync(path.join(site, ".git", "info", "exclude"), "");
    git(site, "add", ".storytree/worktree.local.json");
    git(site, "commit", "-m", "check the setup in");
    const checkedIn = await makeWorkspace(as("A"), await park("profile"), "building the profile");
    assert.ok(checkedIn.ok && checkedIn.status === "ready", JSON.stringify(checkedIn));
    assert.match(checkedIn.setup?.steps[0]?.why ?? "", /git tracks it/);
    assert.equal(checkedIn.setup?.steps[0]?.ok, false, "a tracked local file is a failed step");
    assert.ok(!existsSync(path.join(checkedIn.folder, "tracked-ran.txt")), "a checked-in file's commands are not run");
  });
});

test("19.3 · a workspace made in a project with no `.storytree/worktree.local.json` is made exactly as before: nothing is run, copied or shared, and its answer reports no setup", async () => {
  await withWorld(async ({ site, park, as }) => {
    writeFileSync(path.join(site, ".env"), "SECRET=1\n");

    const made = await makeWorkspace(as("A"), await park("email form"), "building the email form");

    assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
    assert.equal("setup" in made, false, "no setup is reported");
    assert.ok(!existsSync(path.join(made.folder, ".env")), "nothing is copied");
  });
});

test("19.1 · the workspace command and the make_workspace tool each report the setup they ran, a line a step, and a failed step with why under a head line counting the failures", async () => {
  await withWorld(async ({ log, library, project, site, park, as }) => {
    writeFileSync(path.join(site, ".env"), "SECRET=1\n");
    localSetup(site, { copy: [".env", "missing.env"], setup: ["node -e \"process.exit(0)\""] }, [".env", "missing.env"]);
    const verb = WORKSPACE_FAMILIES[0]!.bare!;
    const tools = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; data?: Record<string, unknown> }>>();
    sessionTools().registerTools?.((name, _description, _input, act) => { tools.set(name, act as never); });

    const command = await verb.act({ work: await park("email form"), reason: "building the email form", "despite-open-pulls": false }, as("A"), WORDS);
    const tool = await tools.get("make_workspace")!({ increment: await park("reset"), reason: "building the reset" }, { library, log, project, caller: { session: "A" }, folder: site, quietMs: 0, writer: {} } as unknown as ToolCall);

    for (const [door, text] of [["command", command.text], ["tool", tool.text]] as const) {
      assert.match(text, /Set up from \.storytree\/worktree\.local\.json, with 1 step failed/, door);
      assert.match(text, /^ {2}copied \.env$/m, door);
      assert.match(text, /^ {2}FAILED copy missing\.env: the main checkout has nothing there$/m, door);
      assert.match(text, /^ {2}ran node -e "process\.exit\(0\)"$/m, door);
      assert.doesNotMatch(text, /as this project does at session start/, door);
    }
    assert.equal((tool.data?.setup as { steps: unknown[] } | undefined)?.steps.length, 3, "the tool's data carries the steps");

    rmSync(path.join(site, ".storytree"), { recursive: true });
    const plain = await verb.act({ work: await park("profile"), reason: "building the profile", "despite-open-pulls": false }, as("A"), WORDS);
    assert.doesNotMatch(plain.text, /Set up from/);
    assert.match(plain.text, /as this project does at session start/, "with no local file the agent is told to set it up itself, as before");
  });
});

test("19.9 · a workspace made in a project that names no worktree setup says, when the worktree's lockfile names its package manager, that nothing was installed and the one command that installs it", async () => {
  await withWorld(async ({ site, park, as }) => {
    const verb = WORKSPACE_FAMILIES[0]!.bare!;
    git(site, "pull", "--ff-only");
    writeFileSync(path.join(site, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    git(site, "add", "pnpm-lock.yaml");
    git(site, "commit", "-m", "lockfile");
    git(site, "push", "origin", "HEAD:main");

    const made = await verb.act({ work: await park("email form"), reason: "building the email form", "despite-open-pulls": false }, as("A"), WORDS);

    assert.match(made.text, /nothing was installed/);
    assert.match(made.text, /`pnpm install --frozen-lockfile`/);
    assert.doesNotMatch(made.text, /as this project does at session start/);

    const attach = WORKSPACE_FAMILIES[0]!.verbs.find((one) => one.command !== undefined && "name" in one.command && one.command.name === "attach")!;
    const own = path.join(path.dirname(site), "claude app made");
    git(site, "worktree", "add", "-b", "claude/app-made", own, "main");
    const attached = await attach.act({ work: await park("settings"), reason: "build settings" }, as("A", own), WORDS);

    assert.match(attached.text, /nothing was installed: run `pnpm install --frozen-lockfile`/);
    assert.doesNotMatch(attached.text, /as this project does at session start/);
  });
});

test("19.5 · a Codex session attaching the worktree its app just made at the prepared commit has it set up from the local file, reported in the attach's answer, and set up once however often it attaches; a Claude Code session attaching its own worktree runs no setup", async () => {
  await withWorld(async ({ dir, log, library, project, site, park, as }) => {
    writeFileSync(path.join(site, ".env"), "SECRET=1\n");
    localSetup(site, { copy: [".env"], setup: ["node -e \"require('fs').appendFileSync('installed.txt', 'once\\n')\""] }, [".env", "installed.txt"]);
    const increment = await park("email form");
    const prepared = await makeWorkspace(as("B"), increment, "build form");
    assert.ok(prepared.ok && prepared.status === "prepared", JSON.stringify(prepared));
    const folder = path.join(dir, "app made");
    git(site, "worktree", "add", "--detach", folder, prepared.ref);

    const attached = await workspace.attachWorkspace(as("B"), increment, "build form", { folder, ref: prepared.ref, name: prepared.name });

    assert.ok(attached.ok, JSON.stringify(attached));
    assert.equal(readFileSync(path.join(folder, ".env"), "utf8"), "SECRET=1\n", "the file is copied");
    assert.deepEqual(attached.setup?.steps.map(({ kind, ok }) => ({ kind, ok })), [{ kind: "copy", ok: true }, { kind: "run", ok: true }]);
    assert.equal((await release(as("B"), increment)).ok, true);
    const again = await workspace.attachWorkspace(as("B"), increment, "build form", { folder: folder, ref: prepared.ref, name: prepared.name });
    assert.ok(again.ok, JSON.stringify(again));
    assert.equal("setup" in again, false, "a worktree already set up is not set up again");
    assert.equal(readFileSync(path.join(folder, "installed.txt"), "utf8"), "once\n");

    const tools = new Map<string, (args: Record<string, unknown>, call: ToolCall) => Promise<{ text: string; data?: Record<string, unknown> }>>();
    sessionTools().registerTools?.((name, _description, _input, act) => { tools.set(name, act as never); });
    const reset = await park("reset");
    const ready = await makeWorkspace(as("B"), reset, "build reset");
    assert.ok(ready.ok && ready.status === "prepared", JSON.stringify(ready));
    const other = path.join(dir, "app made too");
    git(site, "worktree", "add", "--detach", other, ready.ref);
    const tool = await tools.get("attach_workspace")!({ increment: reset, reason: "build reset", folder: other, ref: ready.ref, name: ready.name }, { library, log, project, caller: { session: "B", harness: "codex" }, folder: site, quietMs: 0, writer: {} } as unknown as ToolCall);
    assert.match(tool.text, /Set up from \.storytree\/worktree\.local\.json:\n {2}copied \.env/);
    assert.doesNotMatch(tool.text, /as this project does at session start/);
    assert.equal((tool.data?.setup as { steps: unknown[] } | undefined)?.steps.length, 2, "the tool's data carries the steps");

    const verb = WORKSPACE_FAMILIES[0]!.verbs.find((one) => one.command !== undefined && "name" in one.command && one.command.name === "attach")!;
    const profile = await park("profile");
    const named = await makeWorkspace(as("B"), profile, "build profile");
    assert.ok(named.ok && named.status === "prepared", JSON.stringify(named));
    const third = path.join(dir, "app made third");
    git(site, "worktree", "add", "--detach", third, named.ref);
    const command = await verb.act({ work: profile, folder: third, ref: named.ref, name: named.name, reason: "build profile" }, as("B"), WORDS);
    assert.match(command.text, /Set up from \.storytree\/worktree\.local\.json:\n {2}copied \.env/);
    assert.doesNotMatch(command.text, /as this project does at session start/);

    const own = path.join(dir, "claude app made");
    git(site, "worktree", "add", "-b", "claude/app-made", own, "main");
    const claude = await workspace.attachWorkspace(as("A", own), await park("settings"), "build settings", { folder: own });
    assert.ok(claude.ok, JSON.stringify(claude));
    assert.equal("setup" in claude, false);
    assert.ok(!existsSync(path.join(own, ".env")), "nothing is copied into a Claude Code session's own worktree");
  });
});

async function withHome(home: string, attended: boolean, body: () => Promise<void>): Promise<void> {
  const before = { home: process.env.STORYTREE_HOME, attended: process.env.CLAUDE_CODE_SESSION_ATTENDED };
  process.env.STORYTREE_HOME = home;
  if (attended) delete process.env.CLAUDE_CODE_SESSION_ATTENDED;
  else process.env.CLAUDE_CODE_SESSION_ATTENDED = "0";
  try {
    await body();
  } finally {
    for (const [name, value] of [["STORYTREE_HOME", before.home], ["CLAUDE_CODE_SESSION_ATTENDED", before.attended]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function checkedInSetup(site: string, setup: unknown, local?: unknown, ignored: readonly string[] = []): void {
  mkdirSync(path.join(site, ".storytree"), { recursive: true });
  writeFileSync(path.join(site, ".git", "info", "exclude"), [".storytree/worktree.local.json", ...ignored].join("\n") + "\n");
  writeFileSync(path.join(site, ".storytree", "worktree.json"), JSON.stringify(setup));
  git(site, "add", ".storytree/worktree.json");
  git(site, "commit", "-m", "check the setup in");
  if (local !== undefined) writeFileSync(path.join(site, ".storytree", "worktree.local.json"), JSON.stringify(local));
}

const WRITES = (name: string) => `node -e "require('fs').writeFileSync('${name}', 'ran')"`;

test("19.6 · a checked-in `.storytree/worktree.json` is read beside the local file, the local file winning key by key, and its setup and teardown commands run only once the user has approved that exact set: before then, or after they change, the workspace is made without them and its answer names the command that approves them", async () => {
  await withWorld(async ({ dir, site, park, as }) => {
    await withHome(path.join(dir, "home"), true, async () => {
      writeFileSync(path.join(site, "a.env"), "A\n");
      writeFileSync(path.join(site, "b.env"), "B\n");
      checkedInSetup(site, { copy: ["a.env"], setup: [WRITES("checked.txt")], teardown: ["node -e \"process.exit(0)\""] }, { copy: ["b.env"] }, ["a.env", "b.env", "checked.txt"]);

      const first = await makeWorkspace(as("A"), await park("email form"), "building the email form");

      assert.ok(first.ok && first.status === "ready", JSON.stringify(first));
      assert.ok(existsSync(path.join(first.folder, "b.env")) && !existsSync(path.join(first.folder, "a.env")), "the local file's copy wins over the checked-in one");
      assert.ok(!existsSync(path.join(first.folder, "checked.txt")), "an unapproved command does not run");
      assert.equal(teardownState(first.folder), "none", "nor is its teardown kept to run");
      const asked = first.setup?.steps.find((step) => !step.ok);
      const fingerprint = /setup needs approval: run `storytree workspace approve-setup ([0-9a-f]{16})`/.exec(asked?.why ?? "")?.[1];
      assert.ok(fingerprint !== undefined, JSON.stringify(first.setup));
      assert.match(asked?.why ?? "", /checked\.txt/, "the commands awaiting approval are named");

      setSetupApproval(realpathSync(site), fingerprint);
      const approved = await makeWorkspace(as("A"), await park("reset"), "building the reset");
      assert.ok(approved.ok && approved.status === "ready", JSON.stringify(approved));
      assert.ok(existsSync(path.join(approved.folder, "checked.txt")), "an approved command runs");
      assert.equal(teardownState(approved.folder), "due", "and its teardown is kept to run");
      assert.ok(approved.setup?.steps.every((step) => step.ok), JSON.stringify(approved.setup));

      checkedInSetup(site, { setup: [WRITES("changed.txt")] }, { copy: ["b.env"] }, ["a.env", "b.env", "checked.txt", "changed.txt"]);
      const changed = await makeWorkspace(as("A"), await park("profile"), "building the profile");
      assert.ok(changed.ok && changed.status === "ready", JSON.stringify(changed));
      assert.ok(!existsSync(path.join(changed.folder, "changed.txt")), "changed commands are asked again");
      const again = /approve-setup ([0-9a-f]{16})/.exec(changed.setup?.steps.find((step) => !step.ok)?.why ?? "")?.[1];
      assert.ok(again !== undefined && again !== fingerprint, JSON.stringify(changed.setup));

      checkedInSetup(site, { setup: [WRITES("checked.txt")] }, { setup: [WRITES("local.txt")] }, ["a.env", "b.env", "checked.txt", "local.txt"]);
      const local = await makeWorkspace(as("A"), await park("settings"), "building the settings");
      assert.ok(local.ok && local.status === "ready", JSON.stringify(local));
      assert.ok(existsSync(path.join(local.folder, "local.txt")) && !existsSync(path.join(local.folder, "checked.txt")), "the local file's setup wins and needs no approval");
      assert.ok(local.setup?.steps.every((step) => step.ok), JSON.stringify(local.setup));
    });
  });
});

test("19.8 · when an agent runs alone (its harness says no one is attending), an unapproved checked-in setup's commands are skipped and the workspace's answer says no one is here to approve them, rather than asking", async () => {
  await withWorld(async ({ dir, site, park, as }) => {
    await withHome(path.join(dir, "home"), false, async () => {
      checkedInSetup(site, { setup: [WRITES("checked.txt")] }, undefined, ["checked.txt"]);
      const verb = WORKSPACE_FAMILIES[0]!.bare!;

      const made = await verb.act({ work: await park("email form"), reason: "building the email form", "despite-open-pulls": false }, as("A"), WORDS);

      assert.match(made.text, /SKIPPED .*no one is here to approve/);
      assert.doesNotMatch(made.text, /setup needs approval/);
      assert.equal(readSetupApproval(realpathSync(site)), undefined);
      const folder = /Made workspace (.+)/.exec(made.text)?.[1]?.trim();
      assert.ok(folder !== undefined && existsSync(folder), made.text);
      assert.ok(!existsSync(path.join(folder, "checked.txt")), "the command is skipped");
    });
  });
});

test("19.7 · `storytree workspace approve-setup <fingerprint>` records the user's approval of the checked-in setup's commands only from a person at their own terminal, and is refused, recording nothing, when the fingerprint is not the checked-in file's current one", async () => {
  await withWorld(async ({ dir, site, park, as }) => {
    await withHome(path.join(dir, "home"), true, async () => {
      checkedInSetup(site, { setup: [WRITES("checked.txt")] }, undefined, ["checked.txt"]);
      const made = await makeWorkspace(as("A"), await park("email form"), "building the email form");
      assert.ok(made.ok && made.status === "ready", JSON.stringify(made));
      const fingerprint = /approve-setup ([0-9a-f]{16})/.exec(made.setup?.steps.find((step) => !step.ok)?.why ?? "")?.[1]!;
      const verb = WORKSPACE_FAMILIES[0]!.verbs.find((one) => one.command !== undefined && "name" in one.command && one.command.name === "approve-setup")!;
      const person = { ...as("A", made.folder), session: "person:mick" };
      const tty = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
      const terminal = (on: boolean) => Object.defineProperty(process.stdin, "isTTY", { value: on, configurable: true });
      try {
        terminal(true);
        await assert.rejects(verb.act({ fingerprint }, as("A"), WORDS), /An agent cannot/);
        await assert.rejects(verb.act({ fingerprint: "0000000000000000" }, person, WORDS), /not the fingerprint/);
        terminal(false);
        await assert.rejects(verb.act({ fingerprint }, person, WORDS), /your own terminal/);
        assert.equal(readSetupApproval(realpathSync(site)), undefined, "nothing is recorded");

        terminal(true);
        const approved = await verb.act({ fingerprint }, person, WORDS);
        assert.match(approved.text, /Approved/);
        assert.equal(readSetupApproval(realpathSync(site))?.fingerprint, fingerprint);
      } finally {
        if (tty === undefined) delete (process.stdin as { isTTY?: boolean }).isTTY;
        else Object.defineProperty(process.stdin, "isTTY", tty);
      }
      const after = await makeWorkspace(as("A"), await park("reset"), "building the reset");
      assert.ok(after.ok && after.status === "ready" && existsSync(path.join(after.folder, "checked.txt")), JSON.stringify(after));
    });
  });
});
