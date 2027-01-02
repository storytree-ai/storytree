import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";

import pg from "pg";

import { connect } from "@storytree/library";
import { start } from "@storytree/local-postgres";
import { waitUntil } from "@storytree/test-waits";

import { openActivityLog } from "../activity/index.js";
import { claim, release } from "../claims/index.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { closeOut, readSessions, reapWorktrees } from "./index.js";
import { setUpWorktree } from "../claims/worktree-setup.js";
import { EMPTY_TRASH } from "./worktree-reaper.js";
import { gitWithin } from "./worktree-leftovers.js";

type ProcessFacts = { name: string; startedAt: number; command: string };

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => resolve(port));
  });
});

const postmasterPid = (dataDir: string, pid: number | undefined, startedSec: number, port: number) =>
  [pid, dataDir, startedSec, port, path.dirname(dataDir), "127.0.0.1", "  1234 5678", "ready", ""].join("\n");

const postgresOf = (dataDir: string, startedSec: number, skewMs = 0): ProcessFacts => ({ name: "postgres", startedAt: startedSec * 1000 + skewMs, command: `postgres -D ${dataDir}` });

function holdTrash(repo: string, folder: string): () => void {
  const trash = path.join(repo, ".git", "storytree-reaped");
  const held = path.join(folder, ".pgtest", "held");
  mkdirSync(held, { recursive: true });
  symlinkSync(held, trash, "dir");
  return () => {
    rmSync(trash, { force: true });
    mkdirSync(trash);
  };
}

function steppedClock(releaseAfterMs: number, release: () => void, goneOnceStartedMs = 0) {
  let reads = 0;
  let slept = 0;
  return {
    slept: () => slept,
    now: () => 1_000_000 + (reads++ === 0 ? 0 : goneOnceStartedMs) + slept,
    sleep: async (ms: number) => {
      const before = slept;
      slept += ms;
      if (before < releaseAfterMs && slept >= releaseAfterMs) release();
    },
  };
}

type StandIn = {
  readonly agoSec?: number | undefined;
  readonly stubborn?: boolean;
  readonly lines?: (own: { pid: number; dataDir: string; startedSec: number; port: number }) => string;
  readonly facts: (own: { dataDir: string; startedSec: number; signals: number }) => ProcessFacts;
};

async function reapAgainstStandIn(stand: StandIn) {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const pid = server.pid!;
  try {
    return await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "stand-in");
      git(repo, "worktree", "add", "-q", "-b", "claude/stand-in", folder, "main");
      const dataDir = path.join(folder, ".pgtest", "data");
      mkdirSync(dataDir, { recursive: true });
      const startedSec = Math.floor(Date.now() / 1000) - (stand.agoSec ?? 0);
      const own = { pid, dataDir, startedSec, port: await freePort() };
      writeFileSync(path.join(dataDir, "postmaster.pid"), stand.lines === undefined ? postmasterPid(dataDir, pid, startedSec, own.port) : stand.lines(own));
      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      await log.append(project, { ...here, session: "s-stand-in", folder, branch: "claude/stand-in", kind: "file-edited", files: ["x.ts"] });
      await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/stand-in", open: false, how: "not-ahead" });
      await log.append(project, { ...here, session: "s-stand-in", folder, branch: "claude/stand-in", kind: "closed-out", safe: true, why: "merged", running: 0 });
      const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
      let signals = 0;
      let asked = 0;
      const reaped = await reapWorktrees(observer, {
        everyMs: 0,
        budgetMs: 60_000,
        protect: [],
        empty: (trash: string) => rmSync(trash, { recursive: true, force: true }),
        processOf: (asking: number) => {
          if (asking === pid) asked += 1;
          return stand.facts({ dataDir, startedSec, signals });
        },
        kill: (killing: number) => {
          if (killing !== pid) return;
          signals += 1;
          if (stand.stubborn !== true) server.kill("SIGKILL");
        },
      });
      const alive = (() => {
        try {
          process.kill(pid, 0);
          return server.exitCode === null && server.signalCode === null;
        } catch {
          return false;
        }
      })();
      return { reaped, folder, exists: existsSync(folder), signals, asked, alive };
    });
  } finally {
    server.kill("SIGKILL");
    await log.close();
  }
}

test("4.12, 4.18 a new admitted claim reopens a closed-out session and keeps its fresh worktree before any edit; a later close-out permits reaping", async () => {
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    const library = await storytree.openProject(project);
    const arc = await workRecords(library).createArc({ title: "Continue work", intent: "Build the next piece", endState: "Both pieces landed" });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Next piece", objective: "Continue after close-out", body: "Claim a fresh workspace" });
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      git(repo, "commit", "-q", "--allow-empty", "-m", "first");
      const home = path.join(dir, "ledger");
      mkdirSync(home);
      const who = { log, library, project, session: "continuing", harness: "codex", folder: repo, branch: "main" };
      const session = async () => (await readSessions(log, project)).find((one) => one.session === who.session)!;
      await closeOut(who, { safe: true, why: "Previous work finished" }, { home });
      assert.equal((await session()).closeOut?.verified, true);
      assert.equal((await session()).listing, "hidden");

      const folder = path.join(dir, "next");
      const branch = "codex/next";
      git(repo, "worktree", "add", "-q", "-b", branch, folder, "main");
      const next = { ...who, folder, branch };
      assert.equal((await claim(next, increment.id, "Build the next piece")).ok, true);
      const observer = { log, project, session: "observer", harness: "codex", folder: repo, source: "hook" } as const;
      await log.append(project, { session: observer.session, source: "hook", kind: "branch-state", of: branch, open: false, how: "not-ahead" });
      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
      assert.deepEqual(await reapWorktrees(observer, watch), [], "the fresh claimed worktree stays before any edit");
      assert.equal(existsSync(folder), true);
      assert.equal(git(repo, "branch", "--list", "--format=%(refname:short)", branch).trim(), branch);
      const reopened = await session();
      assert.equal(reopened.closeOut, undefined);
      assert.equal(reopened.listing, "listed");
      assert.equal(reopened.state, "working");

      assert.equal((await release(next, increment.id)).ok, true);
      await closeOut(next, { safe: true, why: "Next work finished, nothing left running" }, { home });
      assert.equal((await session()).closeOut?.verified, true);
      assert.deepEqual(await reapWorktrees(observer, watch), [folder]);
      assert.equal(existsSync(folder), false);
      assert.equal(git(repo, "branch", "--list", branch).trim(), "");
    });
  } finally {
    await log.close();
    await storytree.close();
    await dropTestProjects([project]);
  }
});

test("4.18 a clean worktree whose head is in main, and whose sessions have all closed out or been archived, is removed with its branch; a dirty, unmerged, locked, unknown, still-used, protected or hook-running one stays", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, "a.txt"), "a\n");
      writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
      git(repo, "add", "a.txt", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const trees = path.join(repo, ".claude", "worktrees");
      const tree = (name: string) => {
        git(repo, "worktree", "add", "-q", "-b", `claude/${name}`, path.join(trees, name), "main");
        return path.join(trees, name);
      };
      const [merged, archived, dirty, ahead, locked, unknown, used, guarded, running] =
        ["merged", "archived", "dirty", "ahead", "locked", "unknown", "used", "guarded", "running"].map(tree) as [string, string, string, string, string, string, string, string, string];
      writeFileSync(path.join(dirty, "stray.txt"), "not committed\n");
      writeFileSync(path.join(ahead, "b.txt"), "b\n");
      git(ahead, "add", "b.txt");
      git(ahead, "commit", "-q", "-m", "work");
      git(repo, "worktree", "lock", locked);
      mkdirSync(path.join(merged, "node_modules", "deep"), { recursive: true });
      writeFileSync(path.join(merged, "node_modules", "deep", "x.js"), "");

      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      const left = async (session: string, folder: string, how: "closed-out" | "archived") => {
        const branch = `claude/${path.basename(folder)}`;
        await log.append(project, { ...here, session, folder: path.join(folder, "packages"), branch, kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: branch, open: false, how: "not-ahead" });
        if (how === "closed-out") await log.append(project, { ...here, session, folder, branch, kind: "closed-out", safe: true, why: "merged", running: 0 });
        else await log.append(project, { ...here, session: "observer", folder: repo, kind: "session-archived", of: session, app: "claude-desktop" });
      };
      await left("s-merged", merged, "closed-out");
      await left("s-archived", archived, "archived");
      await left("s-dirty", dirty, "closed-out");
      await left("s-ahead", ahead, "archived");
      await left("s-locked", locked, "closed-out");
      await left("s-guarded", guarded, "closed-out");
      await left("s-running", running, "closed-out");
      await left("s-used", used, "closed-out");
      await log.append(project, { ...here, session: "s-still", folder: used, branch: "claude/used", kind: "file-edited", files: ["y.ts"] });

      const emptied: string[] = [];
      const reaped = await reapWorktrees(
        { log, project, folder: running, session: "observer", harness: "claude-code", source: "hook" },
        { everyMs: 0, budgetMs: 60_000, protect: [path.join(guarded, "packages", "session-management", "dist", "storytree-hook.mjs")], empty: (trash) => { emptied.push(trash); rmSync(trash, { recursive: true, force: true }); } },
      );

      assert.deepEqual([...reaped].sort(), [archived, merged].sort());
      for (const gone of [archived, merged]) assert.equal(existsSync(gone), false, `${gone} is deleted`);
      for (const kept of [dirty, ahead, locked, unknown, used, guarded, running]) assert.equal(existsSync(kept), true, `${kept} stays`);
      const listed = git(repo, "worktree", "list", "--porcelain");
      assert.equal(listed.includes("/merged\n"), false, "unregistered");
      assert.equal(listed.includes("/archived\n"), false, "unregistered");
      const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
      assert.equal(branches.includes("claude/merged"), false, "its merged branch is deleted");
      assert.equal(branches.includes("claude/ahead"), true);
      assert.equal(emptied.length, 1, "the trash is handed on to be emptied once");
    });
  } finally {
    await log.close();
  }
});

test("4.18 a merged worktree is compared with origin/main when the clone has no origin/HEAD and its local main is behind", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      git(repo, "commit", "-q", "--allow-empty", "-m", "first");
      git(dir, "init", "-q", "--bare", "-b", "main", path.join(dir, "origin.git"));
      git(repo, "remote", "add", "origin", path.join(dir, "origin.git"));
      git(repo, "push", "-q", "origin", "main");
      const folder = path.join(repo, ".claude", "worktrees", "landed");
      git(repo, "worktree", "add", "-q", "-b", "claude/landed", folder, "main");
      git(folder, "commit", "-q", "--allow-empty", "-m", "work");
      git(folder, "push", "-q", "origin", "HEAD:main");
      assert.throws(() => git(repo, "rev-parse", "--abbrev-ref", "origin/HEAD"), "no origin/HEAD in this clone");

      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      await log.append(project, { ...here, session: "s-landed", folder, branch: "claude/landed", kind: "file-edited", files: ["x.ts"] });
      await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/landed", open: false, how: "not-ahead" });
      await log.append(project, { ...here, session: "s-landed", folder, branch: "claude/landed", kind: "closed-out", safe: true, why: "merged", running: 0 });
      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
      assert.deepEqual(await reapWorktrees({ log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" }, watch), [folder]);
      assert.equal(existsSync(folder), false);
    });
  } finally {
    await log.close();
  }
});

test("4.18 a merged, clean worktree whose sessions have all ended or gone silent is removed though none closed out verified, where the machine's processes can be read; one a live process still works in stays", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  let occupant: ReturnType<typeof spawn> | undefined;
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      git(repo, "commit", "-q", "--allow-empty", "-m", "first");
      const trees = path.join(repo, ".claude", "worktrees");
      const [handed, exited, silent, occupied] = ["handed", "exited", "silent", "occupied"].map((name) => {
        git(repo, "worktree", "add", "-q", "-b", `claude/${name}`, path.join(trees, name), "main");
        return path.join(trees, name);
      }) as [string, string, string, string];
      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      const worked = async (session: string, folder: string, at?: string) => {
        const branch = `claude/${path.basename(folder)}`;
        await log.append(project, { ...here, session, folder, branch, kind: "file-edited", files: ["x.ts"] }, at === undefined ? {} : { at });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: branch, open: false, how: "not-ahead" });
      };
      await worked("lane", handed);
      await log.append(project, { ...here, session: "lane", folder: repo, kind: "closed-out", safe: false, why: "handed to the watcher" });
      await log.append(project, { ...here, session: "lane", folder: repo, kind: "turn-ended", exits: true, background: 0 });
      await worked("fixer", exited);
      await log.append(project, { ...here, session: "fixer", folder: exited, kind: "session-ended", reason: "exit" });
      await worked("silent", silent, new Date(Date.now() - 13 * 60 * 60_000).toISOString());
      await worked("left-behind", occupied);
      await log.append(project, { ...here, session: "left-behind", folder: occupied, kind: "session-ended", reason: "exit" });
      occupant = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { cwd: occupied, stdio: "ignore" });

      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
      const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
      assert.deepEqual(await reapWorktrees(observer, { ...watch, inUse: () => undefined }), [], "where no process can be read, only a verified close-out or an archive lets one go");
      const reaped = await reapWorktrees(observer, watch);
      assert.deepEqual([...reaped].sort(), [exited, handed, silent].sort());
      for (const gone of [handed, exited, silent]) assert.equal(existsSync(gone), false, `${gone} is deleted`);
      assert.equal(existsSync(occupied), true, "a live process works in it");
      const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
      assert.equal(branches.includes("claude/handed"), false, "its merged branch is deleted");
      assert.equal(branches.includes("claude/occupied"), true);
    });
  } finally {
    occupant?.kill();
    await log.close();
  }
});

test("4.37 a worktree reaped while a test Postgres still runs on its .pgtest/data has that server stopped and the folder removed", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "tested");
      git(repo, "worktree", "add", "-q", "-b", "claude/tested", folder, "main");
      const server = await start({ dataDir: path.join(folder, ".pgtest", "data"), serverLog: path.join(dir, "pg.log"), toolLog: path.join(dir, "tools.log") });
      try {
        const connectsOn = async (url: string) => {
          const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 30_000 });
          client.on("error", () => undefined);
          try {
            await client.connect();
          } finally {
            await client.end().catch(() => undefined);
          }
        };
        await connectsOn(server.url);
        const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
        await log.append(project, { ...here, session: "s-tested", folder, branch: "claude/tested", kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/tested", open: false, how: "not-ahead" });
        await log.append(project, { ...here, session: "s-tested", folder, branch: "claude/tested", kind: "closed-out", safe: true, why: "merged", running: 0 });
        const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
        assert.deepEqual(await reapWorktrees({ log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" }, watch), [folder]);
        assert.equal(existsSync(folder), false);
        await assert.rejects(connectsOn(server.url), (error: Error & { code?: string }) => {
          assert.ok(error.code === "ECONNREFUSED" || error.code === "28P01", `the server is stopped: its url is refused as no server listens on its port, or as another server's, not for ${error.code}: ${error.message}`);
          return true;
        }, "the server is stopped: its url no longer connects");
      } finally {
        await server.stop();
      }
    });
  } finally {
    await log.close();
  }
});

test("4.37 a worktree whose folder cannot be renamed for a moment after its test Postgres stops, as Windows releases a killed server's handles late, is still removed", { skip: process.platform === "win32" && "platform:posix: the hold is a directory symlink as the trash, which creating needs a privilege on Windows" }, async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "released-late");
      git(repo, "worktree", "add", "-q", "-b", "claude/released-late", folder, "main");
      const server = await start({ dataDir: path.join(folder, ".pgtest", "data"), serverLog: path.join(dir, "pg.log"), toolLog: path.join(dir, "tools.log") });
      try {
        const clock = steppedClock(400, holdTrash(repo, folder));
        const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
        await log.append(project, { ...here, session: "s-late", folder, branch: "claude/released-late", kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/released-late", open: false, how: "not-ahead" });
        await log.append(project, { ...here, session: "s-late", folder, branch: "claude/released-late", kind: "closed-out", safe: true, why: "merged", running: 0 });
        const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }), clock };
        const reaped = await reapWorktrees({ log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" }, watch);
        assert.deepEqual(reaped, [folder], `the folder goes once its hold is released, 400 ms of sleeping on the watch's clock into the pass; slept ${clock.slept()} ms on it`);
        assert.equal(existsSync(folder), false);
        assert.ok(clock.slept() > 0, "a rename was refused, so the pass slept on the watch's clock before the folder went");
      } finally {
        await server.stop();
      }
    });
  } finally {
    await log.close();
  }
});

test("4.37 a worktree whose test Postgres has already exited, leaving its postmaster.pid, and whose folder cannot be renamed for a moment, as Windows releases handles late, is still removed in one pass", { skip: process.platform === "win32" && "platform:posix: the hold is a directory symlink as the trash, which creating needs a privilege on Windows" }, async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "gone-server");
      git(repo, "worktree", "add", "-q", "-b", "claude/gone-server", folder, "main");
      mkdirSync(path.join(folder, ".pgtest", "data"), { recursive: true });
      writeFileSync(path.join(folder, ".pgtest", "data", "postmaster.pid"), `${2 ** 31 - 1}\n`);
      const clock = steppedClock(400, holdTrash(repo, folder));
      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      await log.append(project, { ...here, session: "s-gone", folder, branch: "claude/gone-server", kind: "file-edited", files: ["x.ts"] });
      await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/gone-server", open: false, how: "not-ahead" });
      await log.append(project, { ...here, session: "s-gone", folder, branch: "claude/gone-server", kind: "closed-out", safe: true, why: "merged", running: 0 });
      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }), clock };
      const reaped = await reapWorktrees({ log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" }, watch);
      assert.deepEqual(reaped, [folder], `the folder goes in one pass once its hold is released, 400 ms of sleeping on the watch's clock into it; slept ${clock.slept()} ms on it`);
      assert.equal(existsSync(folder), false);
      assert.ok(clock.slept() > 0, "a rename was refused, so the pass slept on the watch's clock before the folder went");
    });
  } finally {
    await log.close();
  }
});

test("4.37 a worktree whose test Postgres has already exited, leaving its postmaster.pid, and whose folder is still not renamable when the pass's budget ends, is left for a later pass, which removes it", { skip: process.platform === "win32" && "platform:posix: the hold is a directory symlink as the trash, which creating needs a privilege on Windows" }, async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const trees = path.join(repo, ".claude", "worktrees");
      const folder = path.join(trees, "late-folder");
      git(repo, "worktree", "add", "-q", "-b", "claude/late-folder", folder, "main");
      mkdirSync(path.join(folder, ".pgtest", "data"), { recursive: true });
      writeFileSync(path.join(folder, ".pgtest", "data", "postmaster.pid"), `${2 ** 31 - 1}\n`);
      const releaseHold = holdTrash(repo, folder);
      const clock = steppedClock(1_900, releaseHold, 59_000);
      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      await log.append(project, { ...here, session: "s-late", folder, branch: "claude/late-folder", kind: "file-edited", files: ["x.ts"] });
      await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/late-folder", open: false, how: "not-ahead" });
      await log.append(project, { ...here, session: "s-late", folder, branch: "claude/late-folder", kind: "closed-out", safe: true, why: "merged", running: 0 });
      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
      const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
      assert.deepEqual(await reapWorktrees(observer, { ...watch, clock }), [], `the folder is still held when the pass's budget ends, so the pass leaves it; slept ${clock.slept()} ms on the watch's clock`);
      assert.equal(existsSync(folder), true);
      assert.ok(clock.slept() > 0, "a rename was refused, so the pass slept on the watch's clock before it left the folder");
      releaseHold();
      assert.deepEqual(await reapWorktrees(observer, watch), [folder]);
      assert.equal(existsSync(folder), false);
    });
  } finally {
    await log.close();
  }
});

test("4.37 a live process on a worktree's postmaster.pid whose name cannot be read, as a tasklist timing out on a loaded machine, keeps the folder; once its name reads as Postgres, it is stopped and the folder removed", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "slow-tasklist");
      git(repo, "worktree", "add", "-q", "-b", "claude/slow-tasklist", folder, "main");
      const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      const exited = new Promise((resolve) => server.once("exit", resolve));
      try {
        mkdirSync(path.join(folder, ".pgtest", "data"), { recursive: true });
        const dataDir = path.join(folder, ".pgtest", "data");
        const startedSec = Math.floor(Date.now() / 1000) - 30;
        writeFileSync(path.join(dataDir, "postmaster.pid"), postmasterPid(dataDir, server.pid, startedSec, await freePort()));
        const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
        await log.append(project, { ...here, session: "s-slow", folder, branch: "claude/slow-tasklist", kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/slow-tasklist", open: false, how: "not-ahead" });
        await log.append(project, { ...here, session: "s-slow", folder, branch: "claude/slow-tasklist", kind: "closed-out", safe: true, why: "merged", running: 0 });
        const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
        const empty = (trash: string) => rmSync(trash, { recursive: true, force: true });
        let asked = 0;
        const timedOut = (): ProcessFacts => {
          asked += 1;
          throw new Error("spawnSync tasklist ETIMEDOUT");
        };
        assert.deepEqual(await reapWorktrees(observer, { everyMs: 0, budgetMs: 5_000, protect: [], empty, processOf: timedOut }), []);
        assert.ok(asked > 0, "the pass reached the process and asked its name");
        assert.equal(existsSync(folder), true, "a process of unknown name keeps its folder");
        assert.doesNotThrow(() => process.kill(server.pid!, 0), "and is never signalled");

        let tries = 0;
        const slowThenPostgres = () => (++tries < 3 ? timedOut() : postgresOf(dataDir, startedSec));
        assert.deepEqual(await reapWorktrees(observer, { everyMs: 0, budgetMs: 60_000, protect: [], empty, processOf: slowThenPostgres }), [folder]);
        assert.equal(existsSync(folder), false);
        await exited;
      } finally {
        server.kill("SIGKILL");
      }
    });
  } finally {
    await log.close();
  }
});

test("4.37 a stop that does not take, as taskkill timing out on a loaded machine, is tried again within the same pass, so the server is stopped and the folder removed in that one pass", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "stubborn-stop");
      git(repo, "worktree", "add", "-q", "-b", "claude/stubborn-stop", folder, "main");
      const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      let serverGone = false;
      const exited = new Promise((resolve) => server.once("exit", () => {
        serverGone = true;
        resolve(undefined);
      }));
      try {
        mkdirSync(path.join(folder, ".pgtest", "data"), { recursive: true });
        const dataDir = path.join(folder, ".pgtest", "data");
        const startedSec = Math.floor(Date.now() / 1000) - 30;
        writeFileSync(path.join(dataDir, "postmaster.pid"), postmasterPid(dataDir, server.pid, startedSec, await freePort()));
        const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
        await log.append(project, { ...here, session: "s-stubborn", folder, branch: "claude/stubborn-stop", kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/stubborn-stop", open: false, how: "not-ahead" });
        await log.append(project, { ...here, session: "s-stubborn", folder, branch: "claude/stubborn-stop", kind: "closed-out", safe: true, why: "merged", running: 0 });
        const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
        let kills = 0;
        const kill = (pid: number) => {
          if (pid !== server.pid || serverGone) return;
          kills += 1;
          if (kills > 1) server.kill("SIGKILL");
        };
        const watch = {
          everyMs: 0,
          budgetMs: 60_000,
          protect: [],
          empty: (trash: string) => rmSync(trash, { recursive: true, force: true }),
          processOf: (pid: number) => (pid === server.pid && !serverGone ? postgresOf(dataDir, startedSec) : { name: "node", startedAt: Date.now(), command: "node" }),
          kill,
        };
        assert.deepEqual(await reapWorktrees(observer, watch), [folder]);
        assert.equal(existsSync(folder), false);
        await exited;
        assert.ok(kills >= 2, `the stop was tried again within the pass (kill called ${kills} times)`);
      } finally {
        server.kill("SIGKILL");
      }
    });
  } finally {
    await log.close();
  }
});

test("4.37 a postmaster that dies while a remnant of its server still holds its port, as a Windows child inheriting the listening socket, keeps the folder until the port refuses connections, then removes it", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  const remnant = createServer();
  try {
    await new Promise<void>((resolve) => remnant.listen(0, "127.0.0.1", resolve));
    const port = (remnant.address() as AddressInfo).port;
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, ".gitignore"), ".pgtest/\n");
      git(repo, "add", ".gitignore");
      git(repo, "commit", "-q", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "remnant");
      git(repo, "worktree", "add", "-q", "-b", "claude/remnant", folder, "main");
      const postmaster = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      let postmasterGone = false;
      const exited = new Promise((resolve) => postmaster.once("exit", () => {
        postmasterGone = true;
        resolve(undefined);
      }));
      try {
        const dataDir = path.join(folder, ".pgtest", "data");
        mkdirSync(dataDir, { recursive: true });
        const startedSec = Math.floor(Date.now() / 1000) - 30;
        writeFileSync(path.join(dataDir, "postmaster.pid"), postmasterPid(dataDir, postmaster.pid, startedSec, port));
        const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
        await log.append(project, { ...here, session: "s-remnant", folder, branch: "claude/remnant", kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/remnant", open: false, how: "not-ahead" });
        await log.append(project, { ...here, session: "s-remnant", folder, branch: "claude/remnant", kind: "closed-out", safe: true, why: "merged", running: 0 });
        const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
        const watch = {
          everyMs: 0,
          budgetMs: 3_000,
          protect: [],
          empty: (trash: string) => rmSync(trash, { recursive: true, force: true }),
          processOf: (pid: number) => (pid === postmaster.pid && !postmasterGone ? postgresOf(dataDir, startedSec) : { name: "node", startedAt: Date.now(), command: "node" }),
          kill: (pid: number) => {
            if (pid === postmaster.pid && !postmasterGone) postmaster.kill("SIGKILL");
          },
        };
        assert.deepEqual(await reapWorktrees(observer, watch), [], "the port still answers, so the pass leaves the folder for a later one");
        await exited;
        assert.equal(existsSync(folder), true, "the folder stays while a remnant holds the server's port");
        await new Promise<void>((resolve) => remnant.close(() => resolve()));
        assert.deepEqual(await reapWorktrees(observer, { ...watch, budgetMs: 60_000 }), [folder]);
        assert.equal(existsSync(folder), false);
      } finally {
        postmaster.kill("SIGKILL");
      }
    });
  } finally {
    remnant.close();
    await log.close();
  }
});

const POSTGRES_NAMED_BUT_NOT_THIS_SERVER: ReadonlyArray<{ label: string; agoSec?: number | undefined; facts: StandIn["facts"] }> = [
  { label: "started two hours after the file's start time", agoSec: 7_200, facts: ({ dataDir }) => ({ name: "postgres", startedAt: Date.now(), command: `postgres -D ${dataDir}` }) },
  { label: "started ten seconds after the file's start time", facts: ({ dataDir, startedSec }) => postgresOf(dataDir, startedSec, 10_000) },
  { label: "started five minutes before the file's start time", facts: ({ dataDir, startedSec }) => postgresOf(dataDir, startedSec, -300_000) },
  { label: "its command line names another data directory", facts: ({ dataDir, startedSec }) => ({ name: "postgres", startedAt: startedSec * 1000, command: `postgres -D ${dataDir}-other` }) },
  { label: "its command line names no data directory", facts: ({ startedSec }) => ({ name: "postgres", startedAt: startedSec * 1000, command: "postgres: checkpointer" }) },
  { label: "its name is not Postgres", facts: ({ dataDir, startedSec }) => ({ name: "node", startedAt: startedSec * 1000, command: `postgres -D ${dataDir}` }) },
];

test("4.37 a live Postgres-named process on a stale postmaster.pid's pid that started well after the file's start time, or whose command line names another data directory, is never signalled, and the folder is removed", async () => {
  for (const one of POSTGRES_NAMED_BUT_NOT_THIS_SERVER) {
    const outcome = await reapAgainstStandIn({ agoSec: one.agoSec, facts: one.facts });
    assert.ok(outcome.asked > 0, `${one.label}: the pass reached the process and asked its facts`);
    assert.equal(outcome.signals, 0, `${one.label}: it is never signalled`);
    assert.equal(outcome.alive, true, `${one.label}: it is still running`);
    assert.deepEqual(outcome.reaped, [outcome.folder], `${one.label}: the folder is reaped`);
    assert.equal(outcome.exists, false, `${one.label}: the folder is gone`);
  }
});

test("4.37 a live process that is Postgres, started when the postmaster.pid says within a second or a minute's clock difference, and whose command line names the data directory, with slashes either way, is stopped and the folder removed", async () => {
  const confirmed: ReadonlyArray<{ label: string; facts: StandIn["facts"] }> = [
    { label: "started the very second", facts: ({ dataDir, startedSec }) => postgresOf(dataDir, startedSec) },
    { label: "started 1.9 s after the file's second", facts: ({ dataDir, startedSec }) => postgresOf(dataDir, startedSec, 1_900) },
    { label: "started 59 s before the file's second", facts: ({ dataDir, startedSec }) => postgresOf(dataDir, startedSec, -59_000) },
    { label: "its command line writes the directory with backslashes", facts: ({ dataDir, startedSec }) => ({ ...postgresOf(dataDir, startedSec), command: `postgres -D ${dataDir.split("/").join("\\")}` }) },
  ];
  for (const one of confirmed) {
    const outcome = await reapAgainstStandIn({ agoSec: 7_200, facts: one.facts });
    assert.equal(outcome.signals, 1, `${one.label}: it is signalled once`);
    assert.deepEqual(outcome.reaped, [outcome.folder], `${one.label}: the folder is reaped`);
    assert.equal(outcome.exists, false, `${one.label}: the folder is gone`);
  }
});

test("4.37 a postmaster.pid missing its data directory line or its start time line cannot confirm its process, so none is signalled and the folder is removed, where the complete file's process is stopped", async () => {
  const facts: StandIn["facts"] = ({ dataDir, startedSec }) => postgresOf(dataDir, startedSec);
  const complete = await reapAgainstStandIn({ facts });
  assert.equal(complete.signals, 1, "the complete file's process is stopped");
  assert.deepEqual(complete.reaped, [complete.folder]);
  const truncated: ReadonlyArray<{ label: string; lines: NonNullable<StandIn["lines"]> }> = [
    { label: "only the pid", lines: ({ pid }) => `${pid}\n` },
    { label: "the pid and the data directory", lines: ({ pid, dataDir }) => `${pid}\n${dataDir}\n` },
  ];
  for (const one of truncated) {
    const outcome = await reapAgainstStandIn({ facts, lines: one.lines });
    assert.equal(outcome.signals, 0, `${one.label}: never signalled`);
    assert.equal(outcome.alive, true, `${one.label}: still running`);
    assert.deepEqual(outcome.reaped, [outcome.folder], `${one.label}: the folder is reaped`);
    assert.equal(outcome.exists, false, `${one.label}: the folder is gone`);
  }
});

test("4.37 a confirmed postmaster whose first stop does not take, and whose pid then belongs to another server's Postgres process, is not signalled again, and the folder is removed", async () => {
  const takenOver: ReadonlyArray<{ label: string; facts: StandIn["facts"] }> = [
    { label: "the pid's command line now names another data directory", facts: ({ dataDir, startedSec, signals }) => (signals === 0 ? postgresOf(dataDir, startedSec) : { name: "postgres", startedAt: startedSec * 1000, command: `postgres -D ${dataDir}-other` }) },
    { label: "the pid's process now started later", facts: ({ dataDir, startedSec, signals }) => (signals === 0 ? postgresOf(dataDir, startedSec) : postgresOf(dataDir, startedSec, 60_000)) },
  ];
  for (const one of takenOver) {
    const outcome = await reapAgainstStandIn({ stubborn: true, facts: one.facts });
    assert.equal(outcome.signals, 1, `${one.label}: signalled once, for the confirmed postmaster, and never again`);
    assert.equal(outcome.alive, true, `${one.label}: the other process is still running`);
    assert.deepEqual(outcome.reaped, [outcome.folder], `${one.label}: the folder is reaped`);
    assert.equal(outcome.exists, false, `${one.label}: the folder is gone`);
  }
});

test("4.36 a folder under .claude/worktrees that git no longer lists goes once idle if git has all its content, its links removed and never followed; one holding content git lacks, one a live process works in, or one a session wrote in lately stays", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const repo = path.join(dir, "site");
    git(dir, "init", "-q", "-b", "main", repo);
    writeFileSync(path.join(repo, "a.txt"), "a\n");
    writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n.claude/\n");
    git(repo, "add", "a.txt", ".gitignore");
    git(repo, "commit", "-q", "-m", "first");
    const trees = path.join(repo, ".claude", "worktrees");
    const orphan = path.join(trees, "orphan");
    git(repo, "worktree", "add", "-q", "-b", "claude/orphan", orphan, "main");
    rmSync(path.join(orphan, ".git"));
    git(repo, "worktree", "prune");
    const store = path.join(dir, "store", "pkg");
    mkdirSync(store, { recursive: true });
    writeFileSync(path.join(store, "index.js"), "kept\n");
    mkdirSync(path.join(orphan, "node_modules"));
    writeFileSync(path.join(orphan, "node_modules", "built.js"), "generated\n");
    symlinkSync(store, path.join(orphan, "node_modules", "pkg"), "junction");
    const folder = (name: string, files: Record<string, string>) => {
      mkdirSync(path.join(trees, name), { recursive: true });
      for (const [file, text] of Object.entries(files)) writeFileSync(path.join(trees, name, file), text);
      return path.join(trees, name);
    };
    const empty = folder("empty", {});
    const unique = folder("unique", { "a.txt": "a\n", "notes.txt": "only here\n" });
    const used = folder("used", { "a.txt": "a\n" });
    const recent = folder("recent", { "a.txt": "a\n" });
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60_000);
    for (const one of [orphan, empty, unique, used, recent]) utimesSync(one, twoDaysAgo, twoDaysAgo);
    await log.append(project, { harness: "claude-code", source: "hook", machine: "here", session: "s-recent", folder: recent, branch: "main", kind: "file-edited", files: ["a.txt"] });
    const user = spawn(process.execPath, ["-e", "console.log('ready'); setInterval(() => {}, 1000)"], { cwd: used, stdio: ["ignore", "pipe", "ignore"] });
    try {
      await new Promise((resolve) => user.stdout.once("data", resolve));
      const emptyNow = (trash: string) => execFileSync(process.execPath, ["-e", EMPTY_TRASH, trash]);
      const reaped = await reapWorktrees({ log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" }, { everyMs: 0, budgetMs: 60_000, protect: [], empty: emptyNow });
      assert.deepEqual([...reaped].sort(), [empty, orphan].sort());
      for (const gone of [empty, orphan]) assert.equal(existsSync(gone), false, `${gone} is deleted`);
      for (const kept of [unique, used, recent]) assert.equal(existsSync(kept), true, `${kept} stays`);
      assert.equal(existsSync(path.join(repo, ".git", "storytree-reaped")), false, "the trash is emptied, the link with it");
      assert.equal(existsSync(path.join(store, "index.js")), true, "the link's target is untouched");
    } finally {
      user.kill();
      await new Promise((resolve) => (user.exitCode === null && user.signalCode === null ? user.once("exit", resolve) : resolve(undefined)));
      await log.close();
    }
  });
});

test("5.100 · a worktree set up from the local file that names teardown commands has them run in it, in order, by a process of their own once the reaper would remove it, and is removed on a later pass once they have finished, a failed one included; a worktree never set up runs none", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      writeFileSync(path.join(repo, "a.txt"), "a\n");
      git(repo, "add", "a.txt");
      git(repo, "commit", "-q", "-m", "first");
      const said = path.join(dir, "torn-down.txt");
      mkdirSync(path.join(repo, ".storytree"));
      writeFileSync(path.join(repo, ".git", "info", "exclude"), ".storytree/\n");
      const record = (word: string) => `node -e "require('fs').appendFileSync(${JSON.stringify(said).replace(/"/g, "'")}, '${word} ' + require('path').basename(process.cwd()) + '\\n')"`;
      writeFileSync(path.join(repo, ".storytree", "worktree.local.json"), JSON.stringify({ teardown: [record("first"), "node -e \"process.exit(4)\"", record("then")] }));
      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      const tree = async (name: string) => {
        const folder = path.join(dir, name);
        git(repo, "worktree", "add", "-q", "-b", `claude/${name}`, folder, "main");
        await log.append(project, { ...here, session: `s-${name}`, folder, branch: `claude/${name}`, kind: "file-edited", files: ["x.ts"] });
        await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: `claude/${name}`, open: false, how: "not-ahead" });
        await log.append(project, { ...here, session: `s-${name}`, folder, branch: `claude/${name}`, kind: "closed-out", safe: true, why: "merged", running: 0 });
        return folder;
      };
      const setUp = await tree("set-up");
      assert.deepEqual(setUpWorktree(repo, setUp)?.steps, [], "setting up runs no teardown");
      const plain = await tree("plain");
      assert.equal(existsSync(said), false);

      const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
      assert.deepEqual(await reapWorktrees(observer, watch), [plain], "one never set up goes at once");
      assert.equal(existsSync(setUp), true, "one set up stays while its teardown runs");
      const reaped = await waitUntil(async () => { const gone = await reapWorktrees(observer, watch); return gone.length > 0 ? gone : undefined; }, 20_000, "the set-up worktree to be reaped after its teardown");
      assert.deepEqual(reaped, [setUp], "it goes once its teardown has finished");
      assert.equal(existsSync(setUp), false);
      assert.equal(readFileSync(said, "utf8"), "first set-up\nthen set-up\n", "each command ran in the worktree, in order, past a failed one, and only there");
    });
  } finally {
    await log.close();
  }
});

test("5.100 · a set-up worktree whose teardown marker is read mid-write, empty between its truncation and its write, stays for a later pass (regression: reaped mid-teardown on CI's own-health run, 2026-11-02)", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      git(repo, "commit", "-q", "--allow-empty", "-m", "first");
      mkdirSync(path.join(repo, ".storytree"));
      writeFileSync(path.join(repo, ".git", "info", "exclude"), ".storytree/\n");
      writeFileSync(path.join(repo, ".storytree", "worktree.local.json"), JSON.stringify({ teardown: ["node -e \"\""] }));
      const folder = path.join(dir, "set-up");
      git(repo, "worktree", "add", "-q", "-b", "claude/set-up", folder, "main");
      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      await log.append(project, { ...here, session: "s-set-up", folder, branch: "claude/set-up", kind: "file-edited", files: ["x.ts"] });
      await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/set-up", open: false, how: "not-ahead" });
      await log.append(project, { ...here, session: "s-set-up", folder, branch: "claude/set-up", kind: "closed-out", safe: true, why: "merged", running: 0 });
      assert.deepEqual(setUpWorktree(repo, folder)?.steps, []);
      const mark = path.join(path.resolve(folder, git(folder, "rev-parse", "--git-dir").trim()), "storytree-setup.json");
      assert.equal(existsSync(mark), true);

      writeFileSync(mark, "");
      const observer = { log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" } as const;
      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
      assert.deepEqual(await reapWorktrees(observer, watch), [], "a marker caught mid-write keeps the worktree");
      assert.equal(existsSync(folder), true);

      writeFileSync(mark, JSON.stringify({ teardown: ["node -e \"\""], started: { at: Date.now() }, ran: [] }));
      assert.deepEqual(await reapWorktrees(observer, watch), [folder], "once it reads whole and done, it goes");
    });
  } finally {
    await log.close();
  }
});

test("3.46 the look the hooks hand on runs git with the repository's own commands off: reaping a merged worktree, and reading which folders git still lists, starts neither its file-system monitor nor its hooks", async () => {
  const log = await openActivityLog(testServerUrl());
  const project = uniqueProjectName();
  try {
    await withTempDir(async (dir) => {
      const repo = path.join(dir, "site");
      git(dir, "init", "-q", "-b", "main", repo);
      git(repo, "commit", "-q", "--allow-empty", "-m", "first");
      const folder = path.join(repo, ".claude", "worktrees", "landed");
      git(repo, "worktree", "add", "-q", "-b", "claude/landed", folder, "main");
      const marker = path.join(dir, "ran").replace(/\\/g, "/");
      const hooks = path.join(dir, "repo-hooks");
      mkdirSync(hooks);
      for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) {
        writeFileSync(path.join(hooks, hook), `#!/bin/sh\necho ${hook} >> '${marker}'\n`);
        chmodSync(path.join(hooks, hook), 0o755);
      }
      git(repo, "config", "core.hooksPath", hooks);
      git(repo, "config", "core.fsmonitor", `echo fsmonitor >> '${marker}'`);

      const here = { harness: "claude-code", source: "hook", machine: "here" } as const;
      await log.append(project, { ...here, session: "s-landed", folder, branch: "claude/landed", kind: "file-edited", files: ["x.ts"] });
      await log.append(project, { ...here, session: "observer", folder: repo, kind: "branch-state", of: "claude/landed", open: false, how: "not-ahead" });
      await log.append(project, { ...here, session: "s-landed", folder, branch: "claude/landed", kind: "closed-out", safe: true, why: "merged", running: 0 });
      const watch = { everyMs: 0, budgetMs: 60_000, protect: [], empty: (trash: string) => rmSync(trash, { recursive: true, force: true }) };
      assert.deepEqual(await reapWorktrees({ log, project, folder: repo, session: "observer", harness: "claude-code", source: "hook" }, watch), [folder]);
      assert.equal(git(repo, "branch", "--list", "claude/landed").trim(), "", "its branch is deleted");
      assert.equal(gitWithin(60_000)(repo, ["status", "--porcelain"]), "", "the leftovers read finds the checkout clean");
      assert.equal(existsSync(marker), false, existsSync(marker) ? readFileSync(marker, "utf8") : "");
    });
  } finally {
    await log.close();
  }
});
