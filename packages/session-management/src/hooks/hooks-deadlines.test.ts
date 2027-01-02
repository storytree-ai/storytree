import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect as connectTcp, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import path from "node:path";
import { before, test } from "node:test";
import { connect, type NewLine } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import pg from "pg";
import { openActivityLog } from "../activity/index.js";
import { release } from "../claims/index.js";
import { hookFailures, hookFailuresFile } from "./failures.js";
import { BACKGROUND } from "./hooks.js";
import { AFTER_TOOL } from "./codex-delivery.js";
import { HANDED } from "./at-once.js";
import { queueFolder } from "./queue.js";
import { setLibrary } from "@storytree/project-and-caller";
import { takeTurn } from "./remote-turn.js";
import { countingStore, longHistory } from "@storytree/project-and-caller/testing/egress";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, placeTestServer, testServerDataDir, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { MACHINE, recorded, runHook, storytreeHome, projectFolder, linesOf, hookReadings, addedContext, prompted, useHookBuild, hook } from "../testing/hook-world.js";

useHookBuild();

async function slowStore(delayMs: number): Promise<Server> {
  const owner = JSON.parse(readFileSync(`${testServerDataDir()}.owner.json`, "utf8")) as { port: number };
  const slow = createServer((client) => {
    client.pause();
    setTimeout(() => {
      const upstream = connectTcp(owner.port, "127.0.0.1", () => {
        client.pipe(upstream).pipe(client);
        client.resume();
      });
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    }, delayMs);
  });
  await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
  return slow;
}

async function heldAt(pattern: RegExp): Promise<{ port: number; held: () => boolean; close: () => Promise<void> }> {
  const owner = JSON.parse(readFileSync(`${testServerDataDir()}.owner.json`, "utf8")) as { port: number };
  const sockets = new Set<Socket>();
  let held = false;
  const server = createServer((client) => {
    const upstream = connectTcp(owner.port, "127.0.0.1");
    sockets.add(client).add(upstream);
    let asked = "";
    let holding = false;
    client.on("data", (chunk: Buffer) => {
      if (holding) return;
      asked += chunk.toString("latin1");
      holding = pattern.test(asked);
      if (holding) held = true;
      else upstream.write(chunk);
    });
    upstream.pipe(client);
    const done = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("close", done).on("error", done);
    upstream.on("close", done).on("error", done);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    held: () => held,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("3.19 a Claude Code session's end is recorded though Claude Code stops its end hook after 1.5 s and the store takes longer than that to answer: the hook, run as setup registers it, hands its line to one that outlives it", { timeout: 150_000 }, async () => {
  const slow = await slowStore(800);
  try {
    await withTempDir(async (dir) => {
      const tried: string[] = [];
      for (let attempt = 1; attempt <= 3; attempt++) {
        const project = uniqueProjectName();
        const root = path.join(dir, `attempt-${attempt}`);
        mkdirSync(root);
        const home = path.join(root, "slow-home");
        const folder = await projectFolder(root, project, home);
        placeTestServer(path.join(home, "pgdata"), { port: (slow.address() as AddressInfo).port });
        const [command, args] = [process.execPath, [hook, "claude-code", BACKGROUND]];
        const copies = async () => {
          const readings = await hookReadings(home, project);
          return readings === undefined ? undefined : readings.filter((reading) => reading.event.endsWith(HANDED)).length;
        };
        const failures = () => (existsSync(hookFailuresFile(home)) ? readFileSync(hookFailuresFile(home), "utf8").trim() : "none");
        const waiting = () => existsSync(queueFolder(home)) && readdirSync(queueFolder(home)).some((name) => name.endsWith(".jsonl"));
        const kinds = async () => (await linesOf(project)).map((line) => line.kind);

        const ended: string[] = [];
        const sessions: string[] = [];
        for (let run = 0; run < 10 && (ended.length === 0 || ended.at(-1) === "SIGKILL"); run++) {
          const child = spawn(command, args, { env: { ...process.env, STORYTREE_HOME: home }, stdio: ["pipe", "ignore", "ignore"], shell: false });
          child.stdin.on("error", () => undefined);
          const session = `${project}-run-${run}`;
          sessions.push(session);
          const cut = setTimeout(() => child.kill("SIGKILL"), 1_500);
          ended.push(await new Promise<string>((resolve) => {
            child.on("exit", (code, signal) => resolve(signal ?? `exit ${code}`));
            child.stdin.end(JSON.stringify({ ...JSON.parse(recorded("claude-code", "session-end", folder)), session_id: session }));
          }));
          clearTimeout(cut);
        }
        const how = () => `attempt ${attempt}: the hook's runs ended: ${ended.join(", ")}; its failures: ${failures()}`;

        await waitUntil(async () => (await kinds()).includes("session-ended") || ((await copies()) ?? 0) > 0, 30_000, `the handed-on copy's session-ended line or its end (attempt ${attempt}: the hook's runs ended: ${ended.join(", ")})`);
        const landed = await linesOf(project);
        if (landed.some((line) => line.kind === "session-ended")) {
          assert.deepEqual(landed.filter((line) => line.kind !== "session-ended").map((line) => line.kind), [], `nothing but session-ended lines may be in the project's log (${how()})`);
          const perSession = landed.map((line) => line.session);
          assert.deepEqual(perSession.filter((session) => !sessions.includes(session as string)), [], `every landed line belongs to one of the attempt's runs (${how()})`);
          assert.deepEqual(perSession.filter((session, at) => perSession.indexOf(session) !== at), [], `no session has more than one session-ended line (${how()})`);
          return;
        }
        assert.ok(waiting(), `the copy ended without its line landing and left nothing waiting on this machine (${how()})`);
        tried.push(how());
      }
      assert.fail(`no handed-on copy wrote its line in 3 attempts, each left it waiting on this machine (${tried.join(" | ")})`);
    });
  } finally {
    slow.close();
  }
});

test("3.45 a `claude -p` session's last turn is recorded without the mod though Claude Code stops its async hooks as the process exits and the store is slow to answer: the hook, run as setup registers it, hands its line to one that outlives it (regression: that copy ran out of time while it connected, seen on CI, 2026-10-19)", { skip: process.platform === "win32" && "platform:posix: Claude Code stops a hook by SIGTERM, which Windows does not deliver", timeout: 120_000 }, async () => {
  const project = uniqueProjectName();
  const slow = await slowStore(1_200);
  try {
    await withTempDir(async (dir) => {
      const home = path.join(dir, "slow-home");
      const folder = await projectFolder(dir, project, home);
      placeTestServer(path.join(home, "pgdata"), { port: (slow.address() as AddressInfo).port });
      const failures = () => (existsSync(hookFailuresFile(home)) ? readFileSync(hookFailuresFile(home), "utf8").trim() : "none");
      const waitingFor = (session: string) => {
        if (!existsSync(queueFolder(home))) return false;
        return readdirSync(queueFolder(home)).filter((name) => name.endsWith(".jsonl")).some((name) => {
          try {
            return readFileSync(path.join(queueFolder(home), name), "utf8").includes(session);
          } catch {
            return false;
          }
        });
      };
      const kindsOf = async (session: string) => (await linesOf(project)).filter((line) => line.session === session).map((line) => line.kind);
      const ended: string[] = [];
      const runs = () => [...new Set(ended)].map((how) => `${how} ×${ended.filter((one) => one === how).length}`).join(", ");
      let written: string | undefined;
      const run = async (): Promise<boolean> => {
        const session = `${project}-run-${ended.length}`;
        const child = spawn(process.execPath, [hook, "claude-code", AFTER_TOOL], { env: { ...process.env, STORYTREE_HOME: home, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, stdio: ["pipe", "ignore", "ignore"], shell: false });
        child.stdin.on("error", () => undefined);
        const term = setTimeout(() => {
          child.kill("SIGTERM");
          child.stdin.end(JSON.stringify({ ...JSON.parse(recorded("claude-code", "stop", folder)), session_id: session }));
        }, 100);
        ended.push(await new Promise<string>((resolve) => child.on("exit", (code, signal) => resolve(signal ?? `exit ${code}`))));
        clearTimeout(term);
        if (ended.at(-1) === "SIGTERM" || ended.at(-1) === "SIGKILL") return false;
        await waitUntil(async () => (await kindsOf(session)).includes("turn-ended") || waitingFor(session), 15_000, `the handed-on copy to write its line or leave it waiting on this machine: it did neither (the hook's runs ended: ${runs()}; its failures: ${failures()})`);
        if (!(await kindsOf(session)).includes("turn-ended")) return false;
        written = session;
        return true;
      };
      await waitUntil(run, 20_000, "a run whose copy writes the turn-ended line").catch((error: Error) => {
        throw new Error(`${error.message} (the hook's runs ended: ${runs()}; its failures: ${failures()})`);
      });
      assert.deepEqual(await kindsOf(written!), ["turn-ended"], `the hook's runs ended: ${runs()}`);
      const lines = await linesOf(project);
      assert.deepEqual(lines.filter((line) => line.kind !== "turn-ended").map((line) => line.kind), [], `nothing but turn-ended lines may be in the project's log (the hook's runs ended: ${runs()})`);
      const perSession = lines.map((line) => line.session);
      assert.deepEqual(perSession.filter((session, at) => perSession.indexOf(session) !== at), [], `no session has more than one turn-ended line (the hook's runs ended: ${runs()})`);
    });
  } finally {
    slow.close();
  }
});

test("4.10 a pull request's merge is recorded on its branch by the hooks though GitHub takes longer to answer than a hook may run (regression: no hook had ever recorded one, 2026-09-30)", { skip: process.platform === "win32" && "platform:posix: a stand-in gh on PATH must be an .exe on Windows", timeout: 30_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = await projectFolder(dir, project);
    const home = storytreeHome(dir, true);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd: folder, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "first");
    git("switch", "-q", "-c", "claude/fix");
    git("commit", "-q", "--allow-empty", "-m", "work");
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    const pulls = JSON.stringify([{ number: 7, mergedAt: "MERGED_AT", headRefName: "claude/fix", isCrossRepository: false }]);
    writeFileSync(path.join(bin, "gh"), `#!${process.execPath}\nsetTimeout(() => console.log(${JSON.stringify(pulls)}.replace("MERGED_AT", new Date().toISOString())), 6_000);\n`, { mode: 0o755 });

    await runHook("claude-code", recorded("claude-code", "post-tool-use-write", folder), home, [], { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` });
    const merged = async () => (await linesOf(project)).flatMap((line) => (line.kind === "branch-state" ? [[line.of, line.open, line.how, line.pr]] : []));
    await waitUntil(async () => (await merged()).length > 0, 20_000, "the branch's merge to be recorded");
    assert.deepEqual(await merged(), [["claude/fix", false, "merged", 7]]);
  });
});

test("3.21 a hook's reads do not grow with the log's length: the same hooks (a command's finish, which also hands on the look around the machine, a prompt, and the status line) take about as much from the store in a project whose log holds weeks of history as in one whose log holds an hour's", { timeout: 120_000 }, async () => {
  const [short, long] = [uniqueProjectName(), uniqueProjectName()];
  const log = await openActivityLog(testServerUrl());
  try {
    const taken: Record<string, number> = {};
    let history = 0;
    for (const project of [short, long]) {
      await withTempDir(async (dir) => {
        const folder = await projectFolder(dir, project, path.join(dir, "counted-home"));
        for (const session of ["now-1", "now-2"]) {
          const write = (line: Record<string, unknown>) => log.append(project, { session, harness: "claude-code", source: "hook", folder, ...line } as NewLine);
          await write({ kind: "session-started", how: "startup" });
          await write({ kind: "prompt-submitted" });
          await write({ kind: "file-edited", files: [path.join(folder, "src", `${session}.ts`)] });
          await write({ kind: "command-started", command: "pnpm test", call: `${session}-call` });
          await write({ kind: "command-run", command: "pnpm test", call: `${session}-call` });
          await write({ kind: "turn-ended" });
        }
        if (project === long) history = await longHistory(project, folder, 400, MACHINE);

        const store = await countingStore();
        try {
          const home = path.join(dir, "counted-home");
          placeTestServer(path.join(home, "pgdata"), { port: store.port });
          const status = JSON.stringify({ hook_event_name: "Status", session_id: "now-1", cwd: folder, workspace: { current_dir: folder, project_dir: folder } });
          for (const ran of [
            await runHook("claude-code", recorded("claude-code", "post-tool-use-bash", folder), home),
            await runHook("claude-code", recorded("claude-code", "user-prompt-submit", folder), home),
            await runHook("statusline", status, home),
          ]) assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
          await store.settled(1_500, 60_000);
          taken[project] = store.received();
        } finally {
          await store.close();
        }
        assert.ok((await linesOf(project)).some((line) => line.kind === "command-run" && line.command === "echo probe-command"), "the hook wrote its line");
      });
    }
    assert.ok(history > 20_000_000, `the long history is weeks' worth: ${history} bytes`);
    assert.ok(taken[long]! - taken[short]! < 128 * 1024,
      `the hooks took ${taken[short]} bytes from a short log and ${taken[long]} from one ${history} bytes longer: no more than 128 KiB apart`);
  } finally {
    await log.close();
    await dropTestProjects([short, long]);
  }
});

test("3.24 a hook cut off at its deadline while a statement of its waits on the server leaves no statement running there: the server ends it", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const url = new URL(testServerUrl());
    url.pathname = "/storytree-activity";
    await (await openActivityLog(testServerUrl())).close();
    const [holder, looker] = [new pg.Client({ connectionString: url.href }), new pg.Client({ connectionString: url.href })];
    await Promise.all([holder.connect(), looker.connect()]);
    const holderPid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
    const waiting = async () => {
      const { rows } = await looker.query<{ count: string }>(
        "SELECT count(*) FROM pg_stat_activity WHERE datname = 'storytree-activity' AND pg_blocking_pids(pid) @> ARRAY[$1]::int[] AND state = 'active' AND query LIKE '%pg_advisory_xact_lock(hashtext(''storytree.activity''), hashtext($1))%'",
        [holderPid],
      );
      return Number(rows[0]!.count);
    };
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtext('storytree.activity'), hashtext($1))", [project]);
      const ran = await runHook("claude-code", recorded("claude-code", "session-end", folder), home);
      assert.equal(ran.code, 0);
      await waitUntil(async () => (await waiting()) === 0, 3_000, "no statement of the hook's still running once it has gone");
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      await Promise.all([holder.end(), looker.end()]);
      await dropTestProjects([project]);
    }
  });
});

test("3.14 a hook cut off at its deadline before its line is written leaves the line waiting on this machine; the next hook uploads it first (regression: a loaded laptop's gate lost a session's start line, 2026-10-29)", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const url = new URL(testServerUrl());
    url.pathname = "/storytree-activity";
    await (await openActivityLog(testServerUrl())).close();
    const holder = new pg.Client({ connectionString: url.href });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtext('storytree.activity'), hashtext($1))", [project]);
      const cut = await runHook("claude-code", recorded("claude-code", "session-start-startup", folder), home);
      assert.equal(cut.code, 0);
      await holder.query("ROLLBACK");
      assert.deepEqual((await linesOf(project)).map((line) => line.kind), [], "nothing was written before the deadline");

      const uploading = await runHook("claude-code", recorded("claude-code", "stop", folder), home, [], { STORYTREE_TEST_GUARD_MS: "30000" });
      assert.equal(uploading.code, 0);
      const failures = existsSync(hookFailuresFile(home)) ? readFileSync(hookFailuresFile(home), "utf8").trim() : "none";
      assert.deepEqual((await linesOf(project)).map((line) => line.kind), ["session-started", "turn-ended"], `the cut-off hook's line first, once; hook failures: ${failures}`);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      await holder.end();
      await dropTestProjects([project]);
    }
  });
});

test("3.52 over a wss:// library a hook that finds another hook holding the machine's turn leaves its line waiting and does not reach the library; with the turn free it does", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, false);
    const folder = await projectFolder(dir, project);
    setLibrary(["postgres", "wss://storytree_library@127.0.0.1:9/postgres"], home);
    const input = recorded("claude-code", "post-tool-use-bash", folder);
    const session = (JSON.parse(input) as { session_id: string }).session_id;
    const release = takeTurn(home);
    assert.ok(release !== undefined);
    try {
      assert.equal((await runHook("claude-code", input, home, [AFTER_TOOL])).code, 0);
      assert.deepEqual(hookFailures(home, session).filter((failure) => failure.stage === "reach"), [], "the turn was held: the library was not reached");
      assert.equal(readdirSync(queueFolder(home)).filter((name) => name.endsWith(".jsonl")).length, 1, "its line waits on this machine");
    } finally {
      release();
    }
    assert.equal((await runHook("claude-code", input, home, [AFTER_TOOL])).code, 0);
    assert.equal(hookFailures(home, session).filter((failure) => failure.stage === "reach").length, 1, "the turn was free: the library was reached for");
    assert.equal(readdirSync(queueFolder(home)).filter((name) => name.endsWith(".jsonl")).length, 2);
  });
});

test("3.14 a hook cut off at its deadline while it still asks the library whether its checkout is approved leaves its line waiting on this machine; the next hook uploads it first", { timeout: 60_000 }, async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    rmSync(path.join(home, "approved-trunks.json"));
    const unanswering = await heldAt(/FROM trunks WHERE machine = \$1/);
    try {
      placeTestServer(path.join(home, "pgdata"), { port: unanswering.port });
      const cut = await runHook("claude-code", recorded("claude-code", "session-start-startup", folder), home);
      assert.equal(cut.code, 0);
      assert.ok(unanswering.held(), "the hook's question whether its checkout is approved went unanswered");
      placeTestServer(path.join(home, "pgdata"));
      assert.deepEqual((await linesOf(project)).map((line) => line.kind), [], "nothing was written before the deadline");

      const uploading = await runHook("claude-code", recorded("claude-code", "stop", folder), home, [], { STORYTREE_TEST_GUARD_MS: "30000" });
      assert.equal(uploading.code, 0);
      const failures = existsSync(hookFailuresFile(home)) ? readFileSync(hookFailuresFile(home), "utf8").trim() : "none";
      assert.deepEqual((await linesOf(project)).map((line) => line.kind), ["session-started", "turn-ended"], `the cut-off hook's line first, once; hook failures: ${failures}`);
    } finally {
      await unanswering.close();
      await dropTestProjects([project]);
    }
  });
});

test("3.79 · the status line waits as long as the hook's guard time: a guarded status run whose library answers after two seconds still prints its line", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const slow = await slowStore(2_500);
  let reached = 0;
  slow.on("connection", () => {
    reached += 1;
  });
  try {
    await withTempDir(async (dir) => {
      const home = path.join(dir, "slow-home");
      const folder = await projectFolder(dir, project, home);
      placeTestServer(path.join(home, "pgdata"), { port: (slow.address() as AddressInfo).port });
      const input = JSON.stringify({ hook_event_name: "Status", session_id: "cc-1", cwd: folder, workspace: { current_dir: folder, project_dir: folder } });
      const ran = await runHook("statusline", input, home, [], { STORYTREE_TEST_GUARD_MS: "60000" });
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
      assert.equal(ran.stdout, "storytree · holds nothing · no other agents working");
      assert.ok(reached > 0, "the line was drawn from the library behind the delayed connection");
    });
  } finally {
    slow.close();
    await dropTestProjects([project]);
  }
});

test("3.7 · a guarded prompt whose store answers after 2.5 s still gets the definition of the term it names", { timeout: 150_000 }, async () => {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const slow = await slowStore(2_500);
  let reached = 0;
  slow.on("connection", () => {
    reached += 1;
  });
  try {
    const claim = await (await storytree.openProject(project)).defineTerm({ term: "Claim", meaning: "Holding a capability while you build it." });
    await withTempDir(async (dir) => {
      const home = path.join(dir, "slow-home");
      const folder = await projectFolder(dir, project, home);
      placeTestServer(path.join(home, "pgdata"), { port: (slow.address() as AddressInfo).port });
      const session = `${project}-slow-prompt`;
      const ran = await runHook("claude-code", prompted("claude-code", folder, "Who holds the claim?", session), home, [], { STORYTREE_TEST_GUARD_MS: "60000" });
      assert.deepEqual({ code: ran.code, stderr: ran.stderr }, { code: 0, stderr: "" });
      assert.equal(
        addedContext(ran),
        [
          "[storytree] Definitions from this project's library for terms in this prompt (open an artifact by its id to read all of it):",
          `- Claim (${claim.id}): Holding a capability while you build it.`,
        ].join("\n"),
        `hook failures: ${JSON.stringify(hookFailures(home, session))}`,
      );
      assert.ok(reached > 0, "the definition was read from the library behind the delayed connection");
    });
  } finally {
    slow.close();
    await storytree.close();
    await dropTestProjects([project]);
  }
});
