import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { connect } from "@storytree/library";
import { inMainCheckout } from "@storytree/project-and-caller";
import { openActivityLog } from "@storytree/session-management";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { alive } from "../mutation/test-postgres.js";
import { standInFactory, voiceDoorIn } from "../testing/hear-factory.js";
import { hear } from "../testing/hear-verb.js";

const ROOT = realpathSync(fileURLToPath(new URL("../../../../../../", import.meta.url)));
const RUNNER = fileURLToPath(new URL("../testing/hear-run.ts", import.meta.url));
const PG = "/usr/lib/postgresql/16/bin";
const PASSWORD = "source-secret";
const BESIDE_THE_SANDBOX = "/var/tmp";
const SCRATCH = "st-hear-test-";

const CAN_HEAR = process.platform === "linux"
  && [`${PG}/initdb`, `${PG}/pg_dump`].every((tool) => existsSync(tool))
  && spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-all", "--die-with-parent", "true"]).status === 0;
const ON_THE_BOX = { timeout: 180_000, skip: CAN_HEAR ? false : "other: hearing needs bubblewrap able to make a sandbox, and Postgres 16's tools, as the Mint box has" };

const FIRST = "FIRST-the-merge-queue-is-on";
const SECOND = "SECOND-the-box-was-renamed";
const HEARD = "HEARD-last-week-already";
const PLANTED = "PLANTED-the-open-question-again";

const cleanups: (() => unknown)[] = [];
after(async () => {
  for (const clean of cleanups.reverse()) await clean();
});

before(async () => {
  for (const base of [tmpdir(), BESIDE_THE_SANDBOX].filter((one) => existsSync(one))) {
    for (const name of readdirSync(base).filter((one) => one.startsWith(SCRATCH))) {
      if (!alive(Number.parseInt(name.slice(SCRATCH.length), 10))) await removeTemp(join(base, name)).catch(() => undefined);
    }
  }
});

function scratch(prefix: string, base = tmpdir()): string {
  const folder = realpathSync(mkdtempSync(join(base, `${SCRATCH}${process.pid}-${prefix}`)));
  cleanups.push(() => removeTemp(folder));
  return folder;
}

function newIncrement(): { increment: string; pictures: string } {
  const increment = `increment_${randomBytes(6).toString("hex")}`;
  const pictures = `/tmp/qa-${increment}-pictures`;
  cleanups.push(() => removeTemp(pictures));
  return { increment, pictures };
}

async function withEnv<T>(env: Readonly<Record<string, string | undefined>>, body: () => Promise<T>): Promise<T> {
  const before = new Map(Object.keys(env).map((name) => [name, process.env[name]]));
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    for (const [name, value] of Object.entries(env)) set(name, value);
    return await body();
  } finally {
    for (const [name, value] of before) set(name, value);
  }
}

function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => !statSync(join(folder, name)).isDirectory());
}

function unsetPostgres(): Record<string, undefined> {
  return Object.fromEntries([...Object.keys(process.env).filter((name) => /^PG[A-Z]+$/.test(name)), "STORYTREE_TEST_PG_URL", "STORYTREE_TEST_PG_ADMIN_URL"].map((name) => [name, undefined]));
}

interface Proc {
  readonly pid: number;
  readonly parent: number;
  readonly born: string;
  readonly state: string;
  readonly argv: string;
  readonly env: string;
}

function read(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function processes(): Proc[] {
  return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
    const stat = read(`/proc/${pid}/stat`);
    if (stat === "") return [];
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return [{ pid: Number(pid), parent: Number(rest[1]), born: rest[19]!, state: rest[0]!, argv: read(`/proc/${pid}/cmdline`).split("\0").join(" ").trim(), env: read(`/proc/${pid}/environ`) }];
  });
}

function ofRun(mark: string, factory: string): Proc[] {
  return processes().filter((one) => one.pid !== process.pid && one.state !== "Z" && (one.env.split("\0").includes(`HEAR_TEST_RUN=${mark}`) || one.argv.includes(factory)));
}

function under(root: number): Proc[] {
  const all = processes();
  const found: Proc[] = [];
  for (let parents = [root]; parents.length > 0;) {
    const children = all.filter((one) => parents.includes(one.parent));
    found.push(...children);
    parents = children.map(({ pid }) => pid);
  }
  return found;
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

interface Source {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly socket: string;
  readonly port: number;
  snapshot(): string;
}

let source: Promise<Source> | undefined;

async function startSource(): Promise<Source> {
  const dir = scratch("hear-src-", BESIDE_THE_SANDBOX);
  const data = join(dir, "data");
  const port = await freePort();
  execFileSync(`${PG}/initdb`, ["-D", data, "-U", "hear_source", "--auth-local=trust", "--auth-host=scram-sha-256", "-E", "UTF8"], { stdio: "ignore" });
  const log = openSync(join(dir, "log"), "a");
  const server = spawn("setpriv", ["--pdeathsig", "QUIT", `${PG}/postgres`, "-D", data, "-p", String(port), "-k", dir, "-c", "listen_addresses=127.0.0.1", "-c", "fsync=off"], { stdio: ["ignore", log, log] });
  closeSync(log);
  server.unref();
  cleanups.push(async () => {
    if (server.exitCode !== null || server.signalCode !== null) return;
    server.ref();
    const gone = new Promise((done) => server.once("exit", done));
    server.kill("SIGQUIT");
    await gone;
  });
  await waitUntil(() => {
    if (server.exitCode !== null) throw new Error(`the source cluster did not start:\n${readFileSync(join(dir, "log"), "utf8")}`);
    return spawnSync(`${PG}/pg_isready`, ["-q", "-h", dir, "-p", String(port)]).status === 0;
  }, 60_000, "the source cluster to accept connections");
  const psql = (database: string, command: string) => execFileSync(`${PG}/psql`, ["-X", "-w", "-At", "-v", "ON_ERROR_STOP=1", "-h", dir, "-p", String(port), "-U", "hear_source", "-d", database, "-c", command], { encoding: "utf8" }).trim();
  psql("postgres", `create role storytree_library login createdb password '${PASSWORD}'`);
  psql("postgres", `create role storytree_voice login password '${PASSWORD}'`);

  const url = `postgres://storytree_library:${PASSWORD}@127.0.0.1:${port}/postgres`;
  const home = scratch("hear-home-", BESIDE_THE_SANDBOX);
  await withEnv({ STORYTREE_HOME: home }, async () => {
    const storytree = await connect({ url });
    try {
      await (await storytree.openProject("storytree")).close();
    } finally {
      await storytree.close();
    }
    await (await openActivityLog(url)).close();
  });
  for (const [index, title] of [FIRST, SECOND, HEARD].entries()) {
    const fields = JSON.stringify({ title, what: "what happened", about: "PR 1", at: `2026-12-0${index + 1}T00:00:00.000Z`, by: "session:test" });
    psql("storytree_storytree", `insert into record (id, type, version, fields, created_at, updated_at) values ('fyi_00000000000${index + 1}', 'fyi', 1, '${fields}', now(), now())`);
  }
  psql("postgres", `create database "storytree-voice" owner storytree_library`);
  psql("storytree-voice", "create table heard (item text primary key); alter table heard owner to storytree_library; grant select, insert on heard to storytree_voice");
  psql("storytree-voice", `insert into heard values ('${HEARD}')`);
  psql("postgres", `create database "storytree-quality" owner storytree_library`);
  psql("storytree-quality", "create table hit (found text); insert into hit values ('a reviewer hit')");
  psql("storytree_storytree", "insert into media (record_id, name, type, size, sha256, bytes) values ('fyi_000000000001', 'shot.png', 'image/png', 3, 'abc', '\\x010203')");
  psql("storytree_storytree", "insert into feedback_screenshot (record_id, jpeg) values ('fyi_000000000001', '\\x010203')");
  psql("storytree-activity", `insert into transcript_records (project, session, part, start, finish, record) values ('storytree', 'hear-recent', 'main', 0, 24, '{"said":"a private line"}')`);
  psql("storytree-activity", "insert into transcript_readings (project, session, reading) values ('storytree', 'hear-recent', '{}')");
  for (const [session, days] of [["hear-old", 10], ["hear-recent", 8]] as const) psql("storytree-activity", `insert into activity (project, at, session, source, kind, detail) values ('storytree', now() - interval '${days} days', '${session}', 'hear-test', 'note', '{}')`);
  for (const database of ["storytree_storytree", "storytree-activity"]) psql(database, "grant usage on schema public to storytree_voice; grant select on all tables in schema public to storytree_voice");

  writeFileSync(join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: `postgres://storytree_library@127.0.0.1:${port}/postgres` } }));
  writeFileSync(join(home, "auth.json"), JSON.stringify({ postgres: { key: PASSWORD } }));
  writeFileSync(join(home, "machine.json"), JSON.stringify({ id: "hear-test-machine", name: "hear-test" }));
  writeFileSync(join(home, "approved-trunks.json"), JSON.stringify({ machine: "hear-test-machine", trunks: [{ project: "storytree", folder: inMainCheckout(ROOT) }] }));

  const snapshot = () => {
    const databases = psql("postgres", "select datname from pg_database where not datistemplate order by 1").split("\n");
    const rows = databases.flatMap((database) => {
      const tables = psql(database, "select format('%I.%I', schemaname, tablename) from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1").split("\n").filter((name) => name !== "");
      return [database, ...tables.flatMap((table) => [`${database} ${table}`, psql(database, `select t::text from ${table} t order by 1`)])];
    });
    return [psql("postgres", "select rolname, rolpassword from pg_authid order by 1"), ...rows].join("\n");
  };
  return { env: { ...unsetPostgres(), PGHOST: dir, PGPORT: String(port), PGUSER: "hear_source", STORYTREE_HOME: home }, socket: join(dir, `.s.PGSQL.${port}`), port, snapshot };
}

async function hearing(factory: string): Promise<{ source: Source; env: Record<string, string | undefined>; mark: string; temp: string }> {
  source ??= startSource();
  const started = await source;
  const mark = randomBytes(8).toString("hex");
  const temp = scratch("hear-tmp-");
  cleanups.push(() => {
    for (const { pid } of ofRun(mark, factory)) process.kill(pid, "SIGKILL");
  });
  return { source: started, mark, temp, env: { ...started.env, STORYTREE_FACTORY: factory, TMPDIR: temp, HEAR_TEST_RUN: mark, TSX_DISABLE_CACHE: "1" } };
}

async function mainRun() {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { source: from, env, mark, temp } = await hearing(factory);
  const web = http.createServer((_request, response) => response.end("reached"));
  await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
  const disk = join(factory, "kept-by-the-door.txt");
  const steps = [
    { tool: "catch_up" },
    { storytree: ["fyi", "new", "--title", PLANTED, "--what", "told twice", "--about", "PR 2", "--project", "storytree"] },
    { tool: "mark_heard", arguments: { title: SECOND } },
    { tool: "catch_up", arguments: { open: true } },
    { tool: "broken" },
    { tool: "long", arguments: { kib: 2048 } },
    { tool: "who" },
    { tool: "reach", arguments: { socket: from.socket, source: from.port, web: (web.address() as net.AddressInfo).port, disk } },
    { tool: "copy" },
    { tool: "kept" },
  ];
  const { increment, pictures } = newIncrement();
  mkdirSync(pictures);
  chmodSync(pictures, 0o755);
  const before = from.snapshot();
  try {
    const output = await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));
    const left = ofRun(mark, factory);
    const files = existsSync(pictures) ? readdirSync(pictures).map((name) => ({ name, text: readFileSync(join(pictures, name), "utf8"), mode: statSync(join(pictures, name)).mode & 0o777 })) : [];
    return { factory, output, files, folderMode: statSync(pictures).mode & 0o777, left, temp: filesUnder(temp), before, after: from.snapshot(), disk };
  } finally {
    web.close();
  }
}

type Ran = Awaited<ReturnType<typeof mainRun>>;

let ran: Promise<Ran> | undefined;

function savedOnce(run: Ran, what: string, holds: (text: string) => boolean): { name: string; text: string } {
  const found = run.files.filter(({ text }) => holds(text));
  assert.equal(found.length, 1, `one saved file holds ${what}; the folder holds ${run.files.map(({ name }) => name).join(", ")}\n${run.output}`);
  return found[0]!;
}

function answers(run: Ran) {
  const json = (what: string, key: string) => savedOnce(run, what, (text) => text.trimStart().startsWith("{") && text.includes(`"${key}"`));
  return {
    before: savedOnce(run, "the backlog before", (text) => text.includes(`FYI: ${SECOND}`)),
    marked: savedOnce(run, "the mark's answer", (text) => text.trimEnd() === "Marked heard."),
    after: savedOnce(run, "the backlog after", (text) => text.includes(`FYI: ${PLANTED}`) && !text.includes("Recorded FYI")),
    broken: savedOnce(run, "the error answer", (text) => text.trimEnd() === "BROKEN-DRAFTS did not answer"),
    long: savedOnce(run, "the long answer", (text) => text.startsWith("LONG-START")),
    who: json("the door's own account", "repo"),
    reach: json("what the door could reach", "web"),
    copy: json("where the copy was", "folders"),
    kept: json("what the copy kept", "transcripts"),
  };
}

test("15.102 · `quality hear` starts the voice door of the box's configured factory, on the checkout's storytree, against a copy of the library and the door's database, asks each step in order, saves each answer whole to its own file in the increment's pictures folder and prints each file's name and never the text, naming an error answer as one", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());
  const saved = answers(run);

  assert.match(saved.before.text, /To hear: 2/);
  assert.ok(saved.before.text.includes(`FYI: ${FIRST}\nFYI: ${SECOND}`), `both unheard items, in order: ${saved.before.text}`);
  assert.ok(saved.before.text.indexOf("To hear: 2") < saved.before.text.indexOf(`FYI: ${FIRST}`), "every part of an answer is saved, in its order");
  assert.ok(!saved.before.text.includes(HEARD) && !saved.before.text.includes(PLANTED), `what he has heard is left out, and the step that plants comes after: ${saved.before.text}`);
  assert.ok(saved.after.text.includes(`FYI: ${FIRST}\nFYI: ${PLANTED}`), `the storytree step and the mark reached the one door: ${saved.after.text}`);
  assert.ok(!saved.after.text.includes(SECOND) && !saved.after.text.includes(HEARD), saved.after.text);
  assert.equal(saved.long.text.trimEnd(), `LONG-START\n${"y".repeat(2048 * 1024)}\nLONG-END`);

  const who = JSON.parse(saved.who.text) as { factory: string; repo: string; cli: string; writes: boolean };
  assert.deepEqual({ factory: who.factory, repo: who.repo, writes: who.writes }, { factory: run.factory, repo: ROOT, writes: true });
  assert.ok(who.cli.includes(join(ROOT, "packages", "cli")), `the door runs the checkout's storytree: ${who.cli}`);

  const inOrder = [saved.before, saved.marked, saved.after, saved.broken, saved.long, saved.who, saved.reach, saved.copy, saved.kept];
  assert.equal(new Set(inOrder.map(({ name }) => name)).size, 9, "each answer has its own file");
  const others = run.files.filter(({ name }) => !inOrder.some((one) => one.name === name));
  assert.ok(others.length <= 1 && others.every(({ text }) => text.includes("Recorded FYI")), `nothing is left beside the answers and the command's output: ${others.map(({ name }) => name).join(", ")}`);
  const at = inOrder.map(({ name }) => run.output.indexOf(name));
  assert.ok(at.every((position) => position >= 0), `every file's name is printed:\n${run.output}`);
  assert.deepEqual(at, at.toSorted((a, b) => a - b), `the names are printed in the steps' order:\n${run.output}`);
  for (const text of [FIRST, SECOND, PLANTED, "BROKEN-DRAFTS", "LONG-START", "LONG-END", "Marked heard."]) assert.ok(!run.output.includes(text), `the text is never printed, and ${text} was:\n${run.output.slice(0, 2000)}`);
  const lines = run.output.split("\n");
  const naming = (name: string) => lines.filter((line) => line.includes(name));
  assert.ok(naming(saved.broken.name).some((line) => /error/i.test(line)), `the error answer is named as one:\n${run.output}`);
  assert.ok(!inOrder.filter((one) => one !== saved.broken).some(({ name }) => naming(name).some((line) => /error/i.test(line))), `no other answer is named an error:\n${run.output}`);
});

test("15.103 · a `quality hear` run changes nothing in the databases it copies, its door reaches neither their socket nor their port nor any network and writes nothing to the disk, and when it ends no copy, process or temp file is left", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());
  const saved = answers(run);

  assert.equal(run.after, run.before, "the source is as it was, though the steps wrote an FYI and a mark");
  assert.deepEqual(JSON.parse(saved.reach.text), { socket: "refused", source: "refused", web: "refused", disk: "refused" });
  assert.ok(!existsSync(run.disk), "nothing the door wrote is on disk");
  const copies = (JSON.parse(saved.copy.text) as { folders: string[] }).folders;
  assert.ok(copies.length > 0, "the door found the data folder of the copy it read");
  assert.deepEqual(copies.filter((folder) => existsSync(folder)), [], "no copy is left");
  assert.deepEqual(run.left.map(({ argv }) => argv), [], "no process of the run is left");
  assert.deepEqual(run.temp, [], "no file is left in the temp folder");
});

test("15.102 · `quality hear` saves each answer readable by this account alone, a 0600 file in a 0700 folder, though the pictures folder stood open to others before the run", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());
  answers(run);

  assert.equal(run.folderMode.toString(8), "700");
  assert.deepEqual(run.files.filter(({ mode }) => mode !== 0o600).map(({ name, mode }) => `${name} ${mode.toString(8)}`), []);
});

test("15.102 · the copy `quality hear` gives its door holds the library's databases and the door's own, and not the QA ledger's", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());

  const { databases } = JSON.parse(answers(run).copy.text) as { databases: string[] };
  assert.deepEqual(databases, ["storytree-activity", "storytree-voice", "storytree_storytree"]);
});

test("15.102 · the copy `quality hear` gives its door has the tables of pictures, session transcripts and activity, none of the pictures, none of the transcripts and no activity of 10 days ago, and the activity of 8 days ago", ON_THE_BOX, async () => {
  const run = await (ran ??= mainRun());

  assert.deepEqual(JSON.parse(answers(run).kept.text), { media: 0, screenshots: 0, transcripts: 0, readings: 0, activity: ["hear-recent"] });
});

test("15.102 · `quality hear` saves an answer and a storytree step's output holding line and paragraph separators whole", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const title = "PARTED-title\u2028between the separators\u2029of an FYI";
  const steps = [{ tool: "parted" }, { storytree: ["fyi", "new", "--title", title, "--what", "told", "--about", "PR 3", "--project", "storytree"] }];

  await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));

  const saved = readdirSync(pictures).map((name) => readFileSync(join(pictures, name), "utf8"));
  assert.equal(saved.length, 2);
  assert.ok(saved.some((text) => text.trimEnd() === "PARTED-START\u2028between the separators\u2029PARTED-END"), `the answer is saved whole: ${JSON.stringify(saved)}`);
  assert.ok(saved.some((text) => text.includes("Recorded FYI") && text.includes(title)), `the command's output is saved whole: ${JSON.stringify(saved)}`);
});

test("15.102 · `quality hear` refuses a pictures path that is a link, writing nothing through it and leaving the folder it points at as it was", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const pointed = scratch("hear-pointed-");
  chmodSync(pointed, 0o755);
  symlinkSync(pointed, pictures);

  await withEnv(env, () => assert.rejects(hear({ increment, ask: JSON.stringify([{ tool: "who" }]) }, ROOT), (error: Error) => error.message.includes(pictures)));

  assert.deepEqual(readdirSync(pointed), []);
  assert.equal((statSync(pointed).mode & 0o777).toString(8), "755");
});

test("15.102 · `quality hear` refuses when the databases it would copy cannot be read, saying so, and saves nothing", ON_THE_BOX, async () => {
  const { increment, pictures } = newIncrement();

  const said = await refusal(nowhere(process.env["PATH"]!), { increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory: doorFactory() });

  assert.match(said, /databases[^\n]*could not be read/i);
  assert.deepEqual(filesUnder(pictures), []);
});

test("15.102 · `quality hear` saves the whole answer a door sends as an event stream, past a notice sent ahead of it, and saves a JSON-RPC error reply's message as an error, going on to the next step", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const steps = [{ tool: "streamed" }, { tool: "locked" }, { tool: "who" }];

  const output = await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));

  const names = readdirSync(pictures);
  const saved = (tool: string) => {
    const name = names.find((one) => one.endsWith(`-${tool}.txt`));
    assert.ok(name, `the answer of ${tool} is saved; the folder holds ${names.join(", ")}\n${output}`);
    const line = output.split("\n").find((one) => one.includes(name));
    assert.ok(line, `the file of ${tool} is named:\n${output}`);
    return { text: readFileSync(join(pictures, name), "utf8"), line };
  };
  assert.equal(saved("streamed").text, `STREAMED-START\n${"s".repeat(512 * 1024)}\nSTREAMED-END`);
  assert.doesNotMatch(saved("streamed").line, /\(error\)/);
  assert.equal(saved("locked").text, "LOCKED-the-drafts-would-not-open");
  assert.match(saved("locked").line, /\(error\)/);
  assert.doesNotMatch(saved("who").line, /\(error\)/);
  assert.equal(names.length, 3);
});

test("15.102 · `quality hear` saves a storytree step that exits non-zero and marks it alone as an error, going on to the next step, and saves a part of an answer that is not text as its JSON, in its place", ON_THE_BOX, async () => {
  const { env } = await hearing(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)));
  const { increment, pictures } = newIncrement();
  const steps = [{ storytree: ["hear-no-such-command"] }, { tool: "pictured" }];

  const output = await withEnv(env, () => hear({ increment, ask: JSON.stringify(steps) }, ROOT));

  const names = readdirSync(pictures);
  const saved = (ending: string) => {
    const name = names.find((one) => one.endsWith(ending));
    assert.ok(name, `a file ending ${ending} is saved; the folder holds ${names.join(", ")}\n${output}`);
    const line = output.split("\n").find((one) => one.includes(name));
    assert.ok(line, `${name} is named:\n${output}`);
    return { text: readFileSync(join(pictures, name), "utf8"), line };
  };
  assert.match(saved("-1-storytree.txt").text, /hear-no-such-command/);
  assert.match(saved("-1-storytree.txt").line, /\(error\)/);
  assert.equal(saved("-2-pictured.txt").text, `PICTURED-before\n{"type":"image","data":"aGVhcg==","mimeType":"image/png"}\nPICTURED-after`);
  assert.doesNotMatch(saved("-2-pictured.txt").line, /\(error\)/);
});

async function refusedRun(factory: string, steps: readonly object[], path?: string): Promise<{ said: string; saved: string[] }> {
  const { env, mark, temp } = await hearing(factory);
  const { increment, pictures } = newIncrement();
  const PATH = path === undefined ? process.env["PATH"] : `${path}${delimiter}${process.env["PATH"]}`;

  const said = await refusal({ ...env, PATH }, { increment, ask: JSON.stringify(steps) });

  await waitUntil(() => ofRun(mark, factory).length === 0, 20_000, "every process of the failed run to end");
  assert.deepEqual(filesUnder(temp), []);
  return { said, saved: filesUnder(pictures).map((name) => readFileSync(join(pictures, name), "utf8")) };
}

async function failedRun(factory: string, path?: string): Promise<string> {
  const { said, saved } = await refusedRun(factory, [{ tool: "who" }], path);
  assert.deepEqual(saved, [], `nothing is saved: ${said}`);
  return said;
}

test("15.103 · a `quality hear` run whose door exits before it listens fails, saying the voice door did not start with what it printed, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  writeFileSync(join(factory, "plugins", "voice", "src", "bins", "voice.ts"), `process.stdout.write("HEAR-DOOR-PRINTED\\n");\nprocess.stderr.write("HEAR-DOOR-COMPLAINED\\n");\nprocess.exit(1);\n`);

  const said = await failedRun(factory);

  assert.match(said, /voice door did not start/);
  assert.ok(said.includes("HEAR-DOOR-PRINTED") && said.includes("HEAR-DOOR-COMPLAINED"), `what it printed is said: ${said}`);
});

function checkoutWithDoor(base = BESIDE_THE_SANDBOX): string {
  const checkout = scratch("hear-checkout-", base);
  voiceDoorIn(join(checkout, "factory"));
  writeFileSync(join(checkout, "package.json"), JSON.stringify({ type: "module" }));
  mkdirSync(join(checkout, ".storytree"));
  copyFileSync(join(ROOT, ".storytree", "project.json"), join(checkout, ".storytree", "project.json"));
  for (const name of ["node_modules", "packages"]) symlinkSync(join(ROOT, name), join(checkout, name));
  return checkout;
}

test("15.102 · `quality hear` starts the door of `--factory`, over the checkout's own factory folder, and with none the checkout's own over the box's configured one", ON_THE_BOX, async () => {
  const base = scratch("hear-base-", BESIDE_THE_SANDBOX);
  const [configured, named] = [standInFactory(base), standInFactory(base)];
  const checkout = checkoutWithDoor();
  const heardBy = async (factory?: string) => {
    const { env } = await hearing(configured);
    const { increment, pictures } = newIncrement();
    await withEnv(env, () => hear({ increment, ask: JSON.stringify([{ tool: "who" }]), ...(factory === undefined ? {} : { factory }) }, checkout));
    const [name] = readdirSync(pictures);
    return (JSON.parse(readFileSync(join(pictures, name!), "utf8")) as { factory: string }).factory;
  };

  assert.equal(await heardBy(), join(checkout, "factory"));
  assert.equal(await heardBy(named), named);
});

test("15.102 · `quality hear` starts the door of a factory folder lying under /tmp, given as `--factory` or as that of a checkout lying there, though the sandbox has a /tmp of its own", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", "/tmp"));
  const checkout = checkoutWithDoor("/tmp");
  const heardFrom = async (folder: string, given?: string) => {
    const { env } = await hearing(given ?? join(folder, "factory"));
    const { increment, pictures } = newIncrement();
    await withEnv(env, () => hear({ increment, ask: JSON.stringify([{ tool: "who" }]), ...(given === undefined ? {} : { factory: given }) }, folder));
    const [name] = readdirSync(pictures);
    const { factory: answered, repo } = JSON.parse(readFileSync(join(pictures, name!), "utf8")) as { factory: string; repo: string };
    return { factory: answered, repo };
  };

  assert.deepEqual(await heardFrom(ROOT, factory), { factory, repo: ROOT });
  assert.deepEqual(await heardFrom(checkout), { factory: join(checkout, "factory"), repo: checkout });
});

test("15.103 · a `quality hear` run whose door dies part way fails, saying the door ended before answering that step, with the step before answered and saved, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { env, mark, temp } = await hearing(factory);
  const { increment, pictures } = newIncrement();

  await withEnv(env, () => assert.rejects(hear({ increment, ask: JSON.stringify([{ tool: "who" }, { tool: "die" }, { tool: "who" }]) }, ROOT), /door ended[^\n]*before answering step 2\b/));
  const saved = readdirSync(pictures).map((name) => JSON.parse(readFileSync(join(pictures, name), "utf8")) as { factory: string });
  assert.deepEqual(saved.map((answer) => answer.factory), [factory], "the step before was answered");

  await waitUntil(() => ofRun(mark, factory).length === 0, 20_000, "every process of the failed run to end");
  assert.deepEqual(filesUnder(temp), []);
});

test("15.103 · a `quality hear` run killed while its door answers leaves no process of the sandbox, no copy and no temp file", ON_THE_BOX, async () => {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  const { env, mark, temp } = await hearing(factory);
  const { increment } = newIncrement();
  const asked = join(scratch("hear-ask-"), "run.json");
  writeFileSync(asked, JSON.stringify({ input: { increment, ask: JSON.stringify([{ tool: "hang" }]) }, folder: ROOT }));

  const running = await withEnv(env, async () => spawn("setpriv", ["--pdeathsig", "KILL", process.execPath, "--import", import.meta.resolve("tsx"), RUNNER, asked], { cwd: ROOT, env: { ...process.env }, stdio: ["ignore", "ignore", "pipe"] }));
  let errors = "";
  running.stderr.on("data", (chunk) => { errors += String(chunk); });
  let seen: Proc[] = [];
  try {
    const hanging = await waitUntil(() => {
      if (running.exitCode !== null) throw new Error(`the run ended before its door was asked:\n${errors}`);
      return under(running.pid!).find(({ argv }) => argv.startsWith("hear-hang "));
    }, 90_000, "the door to be asked its step");
    const copies = hanging.argv.slice("hear-hang ".length).split(",").filter((folder) => folder !== "");
    seen = [...new Map([...under(running.pid!), ...ofRun(mark, factory)].map((one) => [one.pid, one])).values()];
    assert.ok(seen.some(({ argv }) => /postgres/.test(argv)), `the run holds a copy in a postgres of its own: ${seen.map(({ argv }) => argv).join("\n")}`);

    running.kill("SIGKILL");

    const alive = () => {
      const now = processes();
      return seen.filter((was) => now.some((one) => one.pid === was.pid && one.born === was.born && one.state !== "Z"));
    };
    await waitUntil(() => alive().length === 0 && ofRun(mark, factory).length === 0, 20_000, "every process of the killed run to end");
    assert.ok(copies.length > 0, "the door found the data folder of the copy it read");
    assert.deepEqual(copies.filter((folder) => existsSync(folder)), [], "no copy is left");
    assert.deepEqual(filesUnder(temp), []);
  } finally {
    running.kill("SIGKILL");
    for (const { pid, born } of seen) {
      if (processes().some((one) => one.pid === pid && one.born === born)) process.kill(pid, "SIGKILL");
    }
  }
});

function fakeTools(names: readonly string[], major = 16): { path: string; used: () => string[] } {
  const folder = scratch("hear-path-");
  const log = join(folder, "used.log");
  for (const name of names) {
    const version = name === "bwrap" ? "bubblewrap 0.9.0" : `${name} (PostgreSQL) ${major}.8`;
    writeFileSync(join(folder, name), `#!/bin/sh\ncase "$1" in --version|-V) echo '${version}'; exit 0;; esac\necho "${name} $*" >> '${log}'\nexit 1\n`);
    chmodSync(join(folder, name), 0o755);
  }
  return { path: folder, used: () => read(log).split("\n").filter((line) => line !== "") };
}

const POSTGRES_TOOLS = ["pg_dump", "pg_dumpall", "pg_restore", "psql", "initdb", "pg_ctl", "postgres", "createdb"];

function nowhere(path: string): Record<string, string | undefined> {
  const none = scratch("hear-none-");
  return { ...unsetPostgres(), PGHOST: none, PGPORT: "1", STORYTREE_HOME: none, STORYTREE_FACTORY: none, PATH: path };
}

function emptyFactory(): string {
  return scratch("hear-empty-");
}

function doorFactory(): string {
  return standInFactory(scratch("hear-base-"));
}

async function refusal(env: Record<string, string | undefined>, input: { increment: string; ask: string; factory?: string }, folder = ROOT): Promise<string> {
  let message: string | undefined;
  await withEnv(env, async () => {
    try {
      await hear(input, folder);
    } catch (error) {
      message = (error as Error).message;
    }
  });
  assert.ok(message !== undefined, "quality hear refuses");
  return message;
}

test("15.104 · `quality hear` refuses a step file that is not JSON, not a list or an empty list, and one with faulty steps naming each of them and no sound one, starting nothing", async () => {
  const tools = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  const factory = doorFactory();
  const { increment, pictures } = newIncrement();
  const ask = (text: string) => refusal(nowhere(tools.path), { increment, ask: text, factory });

  assert.match(await ask("catch_up, then the FYIs"), /JSON/i);
  assert.match(await ask(JSON.stringify({ tool: "catch_up" })), /list of steps/i);
  assert.match(await ask("[]"), /list of steps/i);
  const said = await ask(JSON.stringify([
    { tool: "catch_up", arguments: { open: true } },
    {},
    { tool: 7 },
    { storytree: "fyi list" },
    { storytree: ["fyi", 3] },
    { storytree: ["fyi", "list"] },
    { tool: "catch_up", arguments: "all" },
    "catch_up",
    { tool: "catch_up", storytree: ["fyi", "list"] },
    { tool: "who" },
  ]));
  for (const step of [2, 3, 4, 5, 7, 8, 9]) assert.match(said, new RegExp(`step ${step}\\b`, "i"), `step ${step} is at fault:\n${said}`);
  for (const step of [1, 6, 10]) assert.doesNotMatch(said, new RegExp(`step ${step}\\b`, "i"), `step ${step} is sound:\n${said}`);
  assert.deepEqual(tools.used(), []);
  assert.ok(!existsSync(pictures));
});

test("15.104 · `quality hear` refuses an increment id that is not an increment's, one going on into a path and one ending in an increment's id alike, naming it, starting nothing and writing nothing where it points", async () => {
  const tools = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  const factory = doorFactory();
  const escaped = `qa-hear-escaped-${randomBytes(6).toString("hex")}`;

  for (const increment of [`increment_0123456789ab/../${escaped}`, `../${escaped}/increment_0123456789ab`]) {
    const pointed = resolve("/tmp", `qa-${increment}-pictures`);
    cleanups.push(() => removeTemp(pointed));
    const said = await refusal(nowhere(tools.path), { increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory });
    assert.ok(said.includes(`${increment} is no increment's id`), said);
    assert.ok(!existsSync(pointed), pointed);
  }
  assert.deepEqual(tools.used(), []);
});

test("15.104 · `quality hear` refuses a factory folder with no voice door, naming it, whether given as `--factory` or the box's configured one, starting nothing", async () => {
  const tools = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  const ask = JSON.stringify([{ tool: "catch_up" }]);
  const { increment, pictures } = newIncrement();

  const given = emptyFactory();
  const flagged = await refusal(nowhere(tools.path), { increment, ask, factory: given }, checkoutWithDoorFiles());
  assert.ok(flagged.includes(given) && /voice/i.test(flagged), `the folder given is named, over the checkout's own: ${flagged}`);

  const configured = emptyFactory();
  const fallen = await refusal({ ...nowhere(tools.path), STORYTREE_FACTORY: configured }, { increment, ask });
  assert.ok(fallen.includes(configured) && /voice/i.test(fallen), `the box's configured folder is named: ${fallen}`);
  assert.deepEqual(tools.used(), []);
  assert.ok(!existsSync(pictures));
});

function checkoutWithDoorFiles(): string {
  const checkout = scratch("hear-checkout-");
  voiceDoorIn(join(checkout, "factory"));
  return checkout;
}

test("15.104 · `quality hear` on a computer with neither bubblewrap nor Postgres 16's tools on its path refuses, naming both", async () => {
  const { increment, pictures } = newIncrement();
  const said = await refusal(nowhere(scratch("hear-path-")), { increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory: doorFactory() });
  assert.match(said, /bubblewrap|bwrap/i);
  assert.match(said, /Postgres(QL)? 16/i);
  assert.ok(!existsSync(pictures));
});

test("15.104 · `quality hear` names only what is missing: bubblewrap, or Postgres 16's tools where there are none or another version's, starting nothing", { skip: process.platform === "win32" ? "platform:posix: the stand-in tools are shell scripts" : false }, async () => {
  const ask = JSON.stringify([{ tool: "catch_up" }]);
  const factory = doorFactory();
  const said = async (tools: ReturnType<typeof fakeTools>) => {
    const { increment, pictures } = newIncrement();
    const message = await refusal(nowhere(tools.path), { increment, ask, factory });
    assert.deepEqual(tools.used(), []);
    assert.ok(!existsSync(pictures));
    return message;
  };

  const noSandbox = await said(fakeTools(POSTGRES_TOOLS));
  assert.match(noSandbox, /bubblewrap|bwrap/i);
  assert.doesNotMatch(noSandbox, /Postgres(QL)? 16/i);
  for (const tools of [fakeTools(["bwrap"]), fakeTools(["bwrap", ...POSTGRES_TOOLS], 15)]) {
    const noPostgres = await said(tools);
    assert.match(noPostgres, /Postgres(QL)? 16/i);
    assert.doesNotMatch(noPostgres, /bubblewrap|bwrap/i);
  }
});

test("15.103 · a `quality hear` run in which the dump of one database fails after it has written fails, naming that database and what the dump said, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const shim = scratch("hear-shim-");
  writeFileSync(join(shim, "pg_dump"), `#!/bin/sh\ncase " $* " in *" -d storytree-voice "*) ${PG}/pg_dump "$@"; echo 'pg_dump: error: HEAR-DUMP-BROKE part way' >&2; exit 1;; esac\nexec ${PG}/pg_dump "$@"\n`);
  chmodSync(join(shim, "pg_dump"), 0o755);

  const said = await failedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), shim);

  assert.match(said, /storytree-voice[^\n]*HEAR-DUMP-BROKE part way/);
});

function shims(scripts: Readonly<Record<string, string>>): string {
  const folder = scratch("hear-shim-");
  for (const [name, script] of Object.entries(scripts)) {
    writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(folder, name), 0o755);
  }
  return folder;
}

const answersVersion = (name: string) => `case "$1" in --version) exec ${PG}/${name} --version;; esac`;

async function endedAtStepTwo(tool: string): Promise<{ factory: string; said: string; saved: string[] }> {
  const factory = standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX));
  return { factory, ...await refusedRun(factory, [{ tool: "who" }, { tool }]) };
}

test("15.103 · a `quality hear` run whose door drops the connection and stays alive fails, saying the door gave no answer to that step, with the step before saved, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const { factory, said, saved } = await endedAtStepTwo("dropped");

  assert.match(said, /voice door gave no answer to step 2\b/);
  assert.deepEqual(saved.map((text) => (JSON.parse(text) as { factory: string }).factory), [factory]);
});

test("15.103 · a `quality hear` run whose door replies with neither a result nor an error fails, naming the step and the HTTP status, with the step before saved, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const { factory, said, saved } = await endedAtStepTwo("garbled");

  assert.match(said, /step 2 with HTTP 502\b/);
  assert.deepEqual(saved.map((text) => (JSON.parse(text) as { factory: string }).factory), [factory]);
});

test("15.103 · a `quality hear` run in which restoring the roles reports an error other than a role that already exists fails, saying restoring the roles failed with that error alone, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const path = shims({ pg_dumpall: `${answersVersion("pg_dumpall")}\n${PG}/pg_dumpall "$@" || exit\necho 'create role hear_twice;'\necho 'create role hear_twice;'\necho 'grant hear_no_such_role to hear_twice;'` });

  const said = await failedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), path);

  assert.match(said, /restoring the roles into the copy it reads failed: [^\n]*ERROR:[^\n]*hear_no_such_role/);
  assert.doesNotMatch(said, /already exists/);
});

test("15.103 · a `quality hear` run whose sandbox ends non-zero without an answer fails, saying how it ended and the line bwrap printed, with nothing saved and no process or temp file left", ON_THE_BOX, async () => {
  const path = shims({ bwrap: "echo 'bwrap: HEAR-no-new-namespace: Operation not permitted' >&2\nexit 1" });

  const said = await failedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), path);

  assert.match(said, /sandbox ended \(1\): bwrap: HEAR-no-new-namespace: Operation not permitted/);
});

test("15.103 · a `quality hear` run in which the dump of the roles and of one database each write everything and then exit 1 saying nothing fails, naming the roles and that database and no other, and leaves no process and no temp file", ON_THE_BOX, async () => {
  const path = shims({
    pg_dumpall: `${answersVersion("pg_dumpall")}\n${PG}/pg_dumpall "$@"\nexit 1`,
    pg_dump: `${answersVersion("pg_dump")}\ncase " $* " in *" -d storytree-voice "*) ${PG}/pg_dump "$@"; exit 1;; esac\nexec ${PG}/pg_dump "$@"`,
  });

  const { said } = await refusedRun(standInFactory(scratch("hear-base-", BESIDE_THE_SANDBOX)), [{ tool: "who" }], path);

  assert.equal(said, "the voice door run failed: copying: the roles: ended 1\ncopying: storytree-voice: ended 1");
});
