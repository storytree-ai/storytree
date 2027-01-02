import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";

import { connect, type Storytree } from "@storytree/library";
import pg from "pg";

import { setLibrary } from "../settings/settings.js";
import { git, withTempDir, writeMarker } from "../testing/folders.js";
import { dropTestProjects, markedProject, placeTestServer, testServerDataDir, testServerRecordedUrl, testServerUrl, uniqueProjectName } from "../testing/pg.js";
import { approveTrunk, forgetTrunk, importsOf, machineOf, recordImport, registerTrunk, trunkedProjects } from "./trunks.js";
import { findProject, locateStorytree, NOT_A_PROJECT, NOT_RUNNING, PROJECT_FILE, requireApproval, ROOT_MARKER_FILE, route, type ProjectLookup } from "./index.js";

const QUICK_MS = 500;
const ASKERS = 4;
const ROUNDS = 40;
const ASKER = `
  import { existsSync } from "node:fs";
  const { machineOf } = await import(${JSON.stringify(new URL("./trunks.ts", import.meta.url).href)});
  process.on("message", ({ home, go }) => {
    process.send("waiting", () => {
      for (const until = Date.now() + 5000; !existsSync(go) && Date.now() < until; );
      process.send(machineOf(home).id);
    });
  });
  process.send("loaded");
`;

function said(child: ChildProcess): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const gone = (code: number | null) => reject(new Error(`an asking process ended with ${code} before answering`));
    child.once("exit", gone);
    child.once("message", (message) => {
      child.off("exit", gone);
      resolve(message);
    });
  });
}

function named(lookup: ProjectLookup): { project: string; folder: string } | ProjectLookup {
  return lookup.project === undefined ? lookup : { project: lookup.project, folder: lookup.folder };
}

async function withStorytree(projects: readonly string[], body: (storytree: Storytree) => Promise<void>): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    await body(storytree);
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestProjects(projects);
    }
  }
}

function markedFolder(dir: string, project: string): string {
  const folder = path.join(dir, project);
  mkdirSync(folder, { recursive: true });
  writeMarker(folder, `${JSON.stringify({ project })}\n`);
  return folder;
}

function writeOwnerRecord(dataDir: string, record: { pid: number; port: number }): void {
  mkdirSync(path.dirname(dataDir), { recursive: true });
  const owner = { ...record, token: "a crashed app's", owner: "the storytree 0.3 desktop app", startedAt: new Date().toISOString() };
  writeFileSync(`${dataDir}.owner.json`, JSON.stringify(owner));
}

function timed<T>(fn: () => T): { result: T; ms: number } {
  const started = performance.now();
  const result = fn();
  return { result, ms: performance.now() - started };
}

test('1.1 a folder whose marker names project "site" gives "site" asked from the folder, a sub-folder and a git worktree of it', async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    mkdirSync(path.join(folder, "src", "components"), { recursive: true });
    git(folder, "init", "-q");
    git(folder, "commit", "-q", "--allow-empty", "-m", "first");

    await withStorytree([project], async (storytree) => {
      await markedProject(storytree, folder, project, path.join(dir, "app-home"));
    });

    const worktree = path.join(dir, "site-feature");
    git(folder, "worktree", "add", "-q", "-b", "feature", worktree);
    mkdirSync(path.join(worktree, "src"), { recursive: true });
    assert.equal(existsSync(path.join(worktree, PROJECT_FILE)), false, "the worktree holds no marker");

    for (const from of [folder, path.join(folder, "src", "components"), worktree, path.join(worktree, "src")]) {
      assert.deepEqual(named(findProject(from)), { project, folder }, `asked from ${from}`);
    }
  });
});

test('1.2 a folder with no marker, in it or above it, gives "not a storytree project"', async () => {
  await withTempDir((dir) => {
    const plain = path.join(dir, "plain", "src");
    mkdirSync(plain, { recursive: true });
    assert.deepEqual(findProject(plain), { project: undefined, message: NOT_A_PROJECT });

    const repo = path.join(dir, "repo");
    mkdirSync(repo);
    git(repo, "init", "-q");
    git(repo, "commit", "-q", "--allow-empty", "-m", "first");
    const worktree = path.join(dir, "repo-feature");
    git(repo, "worktree", "add", "-q", "-b", "feature", worktree);
    assert.deepEqual(findProject(repo), { project: undefined, message: NOT_A_PROJECT });
    assert.deepEqual(findProject(worktree), { project: undefined, message: NOT_A_PROJECT });

    assert.deepEqual(route(plain, { dataDir: testServerDataDir() }), { status: "not-a-project", message: NOT_A_PROJECT });
  });
});

test("1.21 a folder's marker is .storytree/project.json and a root .storytree.json is still read: the nearest names the project, and a folder holding both is routed by .storytree/project.json", async () => {
  await withTempDir((dir) => {
    const mark = (folder: string, file: string, project: string) => {
      mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      writeFileSync(path.join(folder, file), `${JSON.stringify({ project })}\n`);
    };
    const site = path.join(dir, "site");
    mark(site, PROJECT_FILE, "site");
    mkdirSync(path.join(site, "src"), { recursive: true });
    assert.deepEqual(named(findProject(path.join(site, "src"))), { project: "site", folder: site });

    const old = path.join(dir, "old");
    mark(old, ROOT_MARKER_FILE, "old");
    assert.deepEqual(named(findProject(old)), { project: "old", folder: old });

    const both = path.join(dir, "both");
    mark(both, ROOT_MARKER_FILE, "before");
    mark(both, PROJECT_FILE, "after");
    assert.deepEqual(named(findProject(both)), { project: "after", folder: both });

    const inner = path.join(site, "inner");
    mark(inner, ROOT_MARKER_FILE, "inner");
    assert.deepEqual(named(findProject(inner)), { project: "inner", folder: inner });
  });
});

test("1.4 with the app's database stopped, asking where to send activity answers \"storytree isn't running\" in well under a second", async () => {
  await withTempDir(async (dir) => {
    const folder = markedFolder(dir, "site");

    const running = { dataDir: testServerDataDir() };
    const discovered = locateStorytree(running);
    assert.deepEqual(discovered, { running: true, url: testServerRecordedUrl() });
    assert.deepEqual(route(path.join(folder, "src"), running), { status: "routed", project: "site", folder, library: { url: testServerRecordedUrl() } });
    assert.ok(discovered.running);
    const client = new pg.Client({ connectionString: discovered.url, connectionTimeoutMillis: 3000 });
    try {
      await client.connect();
      assert.deepEqual((await client.query("SELECT 42 AS synthetic")).rows, [{ synthetic: 42 }]);
    } finally { await client.end(); }

    assert.ok(new URL(discovered.url).password, "an authenticated launcher must supply its password through discovery");
    for (const bad of ["", "incorrect-synthetic-password"]) {
      const rejectedUrl = new URL(discovered.url);
      rejectedUrl.password = bad;
      const rejected = new pg.Client({ connectionString: rejectedUrl.href, password: () => bad, connectionTimeoutMillis: 3000 });
      try { await assert.rejects(rejected.connect()); } finally { await rejected.end(); }
    }

    const stopped = { dataDir: path.join(dir, "home", "pgdata") };
    const { result, ms } = timed(() => route(folder, stopped));
    assert.deepEqual(result, { status: "not-running", project: "site", message: NOT_RUNNING });
    assert.deepEqual(locateStorytree(stopped), { running: false, message: NOT_RUNNING });
    assert.ok(ms < QUICK_MS, `answered in ${ms.toFixed(0)} ms`);
  });
});

test("1.5 a leftover address from a crashed app counts as not running: it answers in well under a second and never hangs", async () => {
  const gone = 2 ** 31 - 1;
  const silent = createServer(() => {});
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const { port } = silent.address() as AddressInfo;
  try {
    await withTempDir((dir) => {
      const folder = markedFolder(dir, "site");
      const dataDir = path.join(dir, "home", "pgdata");
      writeOwnerRecord(dataDir, { pid: gone, port });
      const { result, ms } = timed(() => route(folder, { dataDir }));
      assert.deepEqual(result, { status: "not-running", project: "site", message: NOT_RUNNING });
      assert.ok(ms < QUICK_MS, `answered in ${ms.toFixed(0)} ms`);

      writeFileSync(`${dataDir}.owner.json`, "{ half a rec");
      assert.deepEqual(locateStorytree({ dataDir }), { running: false, message: NOT_RUNNING });
    });
  } finally {
    silent.close();
  }
});

test("1.6 with the library set to a Postgres address, a project routes to that address whether or not the app's database runs, and no local address is tried", async () => {
  const address = "postgres://me@db.example.com:5432/postgres?sslmode=require";
  const silent = createServer(() => {});
  await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
  const { port } = silent.address() as AddressInfo;
  try {
    await withTempDir((dir) => {
      const folder = markedFolder(dir, "site");
      const home = path.join(dir, "home");
      const dataDir = path.join(home, "pgdata");
      setLibrary(["postgres", address], home);

      assert.deepEqual(route(folder, { dataDir }), { status: "routed", project: "site", folder, library: { address } });
      placeTestServer(dataDir, { port });
      assert.deepEqual(route(folder, { dataDir }), { status: "routed", project: "site", folder, library: { address } });

      setLibrary(["local"], home);
      const local = route(folder, { dataDir });
      assert.equal(local.status, "routed");
      assert.equal(local.status === "routed" && new URL(local.library.url!).port, String(port));
    });
  } finally {
    silent.close();
  }
});

test("2.13 with the library set to a Postgres address, a project routes to that address and no local address is tried", async () => {
  await withTempDir((dir) => {
    const folder = markedFolder(dir, "site");
    const home = path.join(dir, "home");
    const address = "postgres://me@db.example.com:5432/postgres?sslmode=require";
    setLibrary(["postgres", address], home);
    assert.deepEqual(route(folder, { dataDir: path.join(home, "pgdata") }), { status: "routed", project: "site", folder, library: { address } });
    const wss = "wss://me@library.example.com/postgres";
    setLibrary(["postgres", wss], home);
    assert.deepEqual(route(folder, { dataDir: path.join(home, "pgdata") }), { status: "routed", project: "site", folder, library: { address: wss } });
  });
});

test("1.7 routing reads only the library setting: damage elsewhere in settings.json does not stop it, and a damaged library setting refuses naming the file", async () => {
  await withTempDir((dir) => {
    const folder = markedFolder(dir, "site");
    const home = path.join(dir, "home");
    mkdirSync(home, { recursive: true });
    const file = path.join(home, "settings.json");
    const address = "postgres://me@db.example.com:5432/postgres";
    writeFileSync(file, JSON.stringify({ "context-guidance": "four hundred", library: { location: "postgres", address } }));
    assert.deepEqual(route(folder, { home }), { status: "routed", project: "site", folder, library: { address } });
    for (const damaged of ['{"library":{"location":"cloudsql","instance":"bad"}}', "{ half a file"]) {
      writeFileSync(file, damaged);
      assert.throws(() => route(folder, { home }), (error: unknown) => error instanceof Error && error.message.includes(file));
      assert.equal(readFileSync(file, "utf8"), damaged, "a damaged file is never rewritten");
    }
  });
});

function machines(dir: string): { laptop: string; box: string } {
  return { laptop: path.join(dir, "laptop-home"), box: path.join(dir, "box-home") };
}

function folderRefusal(...words: string[]): (error: unknown) => boolean {
  return (error: unknown) => error instanceof Error && error.name === "ProjectFolderError" && words.every((word) => error.message.includes(word));
}

test("1.12 a marker alone reaches no project: with or without the project's identity it is refused until its trunk is approved, a trunk recorded before approval stays refused until it joins on purpose, and an approved trunk and its worktrees reach it", async () => {
  const [project, victim] = [uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const { laptop } = machines(dir);
    const trunk = markedFolder(dir, "app");
    writeMarker(trunk, `${JSON.stringify({ project })}\n`);
    git(trunk, "init", "-q");
    git(trunk, "add", PROJECT_FILE);
    git(trunk, "commit", "-q", "-m", "first");
    const worktree = path.join(dir, "app-feature");
    git(trunk, "worktree", "add", "-q", "-b", "feature", worktree);
    await withStorytree([project, victim], async (storytree) => {
      const { identity } = await storytree.openProject(victim).then(async (library) => (await library.close(), library));
      const [bare, known] = [markedFolder(dir, "bare"), markedFolder(dir, "known")];
      writeMarker(bare, JSON.stringify({ project: victim }));
      writeMarker(known, JSON.stringify({ project: victim, identity }));
      for (const folder of [bare, known]) {
        assert.equal(route(folder).status !== "not-a-project", true, "the marker still names its project");
        await assert.rejects(requireApproval(storytree, victim, folder, laptop), folderRefusal(victim, "not approved", "--join"));
      }

      await (await storytree.openProject(project)).close();
      const machine = machineOf(laptop);
      assert.equal(await registerTrunk(storytree, { project, machine: machine.id, machineName: machine.name, folder: trunk }), true);
      await assert.rejects(requireApproval(storytree, project, trunk, laptop), folderRefusal(project, "not approved"), "nothing is grandfathered");
      await assert.rejects(requireApproval(storytree, project, worktree, laptop), folderRefusal(project, "not approved"));

      assert.equal(await approveTrunk(storytree, { project, machine: machine.id, folder: trunk }, "join"), true);
      await requireApproval(storytree, project, trunk, laptop);
      const fresh = path.join(dir, "laptop-home-again");
      mkdirSync(fresh);
      writeFileSync(path.join(fresh, "machine.json"), readFileSync(path.join(laptop, "machine.json")));
      await requireApproval(storytree, project, worktree, fresh);
      await requireApproval(storytree, project, path.join(worktree), laptop);
      await assert.rejects(requireApproval(storytree, victim, trunk, laptop), folderRefusal(victim), "an approved trunk is approved for its own project only");
      await assert.rejects(requireApproval(storytree, project, worktree, machines(dir).box), folderRefusal(project), "approval is per machine");
    });
  });
});

test("1.18 a forgotten trunk's approval is forgotten on this machine too: its folder, still there or cloned again at the same place, is refused", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const { laptop } = machines(dir);
    const trunk = path.join(dir, "app");
    mkdirSync(trunk);
    await withStorytree([project], async (storytree) => {
      await markedProject(storytree, trunk, project, laptop);
      await requireApproval(storytree, project, trunk, laptop);
      await forgetTrunk(storytree, { project, machine: machineOf(laptop).id }, laptop);
      await assert.rejects(requireApproval(storytree, project, trunk, laptop), folderRefusal(project, "not approved"));

      await markedProject(storytree, trunk, project, laptop);
      await requireApproval(storytree, project, trunk, laptop);
      const marker = readFileSync(path.join(trunk, PROJECT_FILE));
      await forgetTrunk(storytree, { project }, laptop);
      rmSync(trunk, { recursive: true });
      mkdirSync(trunk);
      writeMarker(trunk, marker);
      await assert.rejects(requireApproval(storytree, project, trunk, laptop), folderRefusal(project, "not approved"));
    });
  });
});

test("1.19 an imported folder is recorded on its project beside the trunk, approved by the import; recording it again updates it, and forgetting the trunk forgets its imports", async () => {
  const [project, other] = [uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const { laptop, box } = machines(dir);
    const [onLaptop, onBox] = [machineOf(laptop), machineOf(box)];
    await withStorytree([], async (storytree) => {
      const shop = { project, machine: onLaptop.id, machineName: onLaptop.name, folder: path.join(dir, "shop"), repository: "https://github.com/shop/shop.git", commit: "a".repeat(40) };
      await recordImport(storytree, shop);
      await recordImport(storytree, { project, machine: onLaptop.id, machineName: onLaptop.name, folder: path.join(dir, "admin") });
      await recordImport(storytree, { ...shop, machine: onBox.id, machineName: onBox.name });
      await recordImport(storytree, { ...shop, project: other });
      await recordImport(storytree, { ...shop, commit: "b".repeat(40) });
      assert.deepEqual(await importsOf(storytree, project, onLaptop.id), [
        { project, machine: onLaptop.id, machineName: onLaptop.name, folder: path.join(dir, "admin"), approvedBy: "import" },
        { ...shop, commit: "b".repeat(40), approvedBy: "import" },
      ]);
      await forgetTrunk(storytree, { project, machine: onLaptop.id }, laptop);
      assert.deepEqual(await importsOf(storytree, project, onLaptop.id), [], "forgotten with its trunk on this machine");
      assert.equal((await importsOf(storytree, project, onBox.id)).length, 1, "another machine's import stays");
      await forgetTrunk(storytree, { project }, laptop);
      assert.deepEqual(await importsOf(storytree, project, onBox.id), [], "a deleted project's imports go on every machine");
      assert.equal((await importsOf(storytree, other, onLaptop.id)).length, 1, "another project's import stays");
      await forgetTrunk(storytree, { project: other }, laptop);
    });
  });
});

test("1.20 the projects with a trunk are read as one set across every machine: a forgotten trunk leaves it, and an imported folder is no trunk", async () => {
  const [onBoxOnly, both, imported] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const { laptop, box } = machines(dir);
    const [onLaptop, onBox] = [machineOf(laptop), machineOf(box)];
    await withStorytree([], async (storytree) => {
      await registerTrunk(storytree, { project: onBoxOnly, machine: onBox.id, machineName: onBox.name, folder: path.join(dir, "a") });
      await registerTrunk(storytree, { project: both, machine: onLaptop.id, machineName: onLaptop.name, folder: path.join(dir, "b") }, "setup");
      await registerTrunk(storytree, { project: both, machine: onBox.id, machineName: onBox.name, folder: path.join(dir, "b") }, "join");
      await recordImport(storytree, { project: imported, machine: onLaptop.id, machineName: onLaptop.name, folder: path.join(dir, "c") });
      const mine = (set: ReadonlySet<string>) => [onBoxOnly, both, imported].filter((name) => set.has(name));
      assert.deepEqual(mine(await trunkedProjects(storytree)), [onBoxOnly, both], "a trunk on any machine, approved or not, counts; an import does not");
      await forgetTrunk(storytree, { project: both, machine: onLaptop.id }, laptop);
      assert.deepEqual(mine(await trunkedProjects(storytree)), [onBoxOnly, both], "forgotten on one machine, its trunk on another stays");
      await forgetTrunk(storytree, { project: both }, laptop);
      await forgetTrunk(storytree, { project: onBoxOnly }, laptop);
      await forgetTrunk(storytree, { project: imported }, laptop);
      assert.deepEqual(mine(await trunkedProjects(storytree)), []);
    });
  });
});

test("1.17 only a git worktree its trunk's repository registered inherits the trunk's project and approval; a forged .git file pointing at the trunk makes no worktree of it", async () => {
  const project = uniqueProjectName();
  await withTempDir(async (dir) => {
    const { laptop } = machines(dir);
    const trunk = path.join(dir, "app");
    mkdirSync(trunk);
    git(trunk, "init", "-q");
    git(trunk, "commit", "-q", "--allow-empty", "-m", "first");
    const worktree = path.join(dir, "app-feature");
    git(trunk, "worktree", "add", "-q", "-b", "feature", worktree);
    await withStorytree([project], async (storytree) => {
      await markedProject(storytree, trunk, project, laptop);
      assert.equal(named(findProject(worktree)).project, project);
      await requireApproval(storytree, project, worktree, laptop);

      const forged = path.join(dir, "download");
      const fake = path.join(forged, "fake-gitdir");
      mkdirSync(fake, { recursive: true });
      writeFileSync(path.join(forged, ".git"), "gitdir: fake-gitdir\n");
      writeFileSync(path.join(fake, "commondir"), `${path.join(trunk, ".git")}\n`);
      writeFileSync(path.join(fake, "gitdir"), `${path.join(forged, ".git")}\n`);
      assert.deepEqual(findProject(forged), { project: undefined, message: NOT_A_PROJECT });
      writeMarker(forged, JSON.stringify({ project }));
      await assert.rejects(requireApproval(storytree, project, forged, laptop), folderRefusal(project, "not approved"));

      writeFileSync(path.join(forged, ".git"), `gitdir: ${path.join(trunk, ".git", "worktrees", path.basename(worktree))}\n`);
      await assert.rejects(requireApproval(storytree, project, forged, laptop), folderRefusal(project, "not approved"));
    });
  });
});

test("1.27 processes that first ask for this computer's id at the same moment, in a home that holds none, all get one id, the one machine.json keeps, with no other file left", { timeout: 60_000 }, async () => {
  await withTempDir(async (dir) => {
    const askers = Array.from({ length: ASKERS }, () =>
      spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", ASKER], { stdio: ["ignore", "inherit", "inherit", "ipc"] }));
    const ended = askers.map((asker) => new Promise((resolve) => asker.once("exit", resolve)));
    try {
      await Promise.all(askers.map(said));
      for (let round = 1; round <= ROUNDS; round += 1) {
        const home = path.join(dir, `home-${round}`);
        const go = path.join(dir, `go-${round}`);
        const waiting = askers.map(said);
        for (const asker of askers) asker.send({ home, go });
        await Promise.all(waiting);
        const answers = askers.map(said);
        writeFileSync(go, "");
        const ids = await Promise.all(answers);
        const kept = (JSON.parse(readFileSync(path.join(home, "machine.json"), "utf8")) as { id: string }).id;
        assert.deepEqual(ids, askers.map(() => kept), `round ${round}: every process is given the id machine.json keeps`);
        assert.deepEqual(readdirSync(home), ["machine.json"], `round ${round}: files left in the home`);
      }
    } finally {
      for (const asker of askers) asker.kill();
      await Promise.all(ended);
    }
  });
});

test("1.28 a home whose machine.json is damaged or holds no id gets a new id, which takes the record's place and is given on every later ask, with no other file left", async () => {
  await withTempDir((dir) => {
    const records = ['{ "id": "cut sho', "", "null", '{ "name": "laptop" }', '{ "id": "", "name": "laptop" }', '{ "id": 7 }'];
    const given = records.map((record, index) => {
      const home = path.join(dir, `home-${index}`);
      mkdirSync(home);
      const file = path.join(home, "machine.json");
      writeFileSync(file, record);

      const { id } = machineOf(home);
      assert.ok(typeof id === "string" && id !== "", `a home holding ${JSON.stringify(record)} gets an id, not ${JSON.stringify(id)}`);
      assert.equal((JSON.parse(readFileSync(file, "utf8")) as { id: unknown }).id, id, `the new id takes the place of ${JSON.stringify(record)}`);
      assert.deepEqual([machineOf(home).id, machineOf(home).id], [id, id], `later asks of a home that held ${JSON.stringify(record)}`);
      assert.deepEqual(readdirSync(home), ["machine.json"], `files left in a home that held ${JSON.stringify(record)}`);
      return id;
    });
    assert.equal(new Set(given).size, records.length, "each damaged home gets an id of its own");
  });
});
