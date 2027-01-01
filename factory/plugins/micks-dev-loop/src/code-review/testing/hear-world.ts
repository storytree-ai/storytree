import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { connect } from "@storytree/library";
import { inMainCheckout } from "@storytree/project-and-caller";
import { openActivityLog } from "@storytree/session-management";
import { removeTemp, waitUntil } from "@storytree/test-waits";

import { alive } from "../mutation/test-postgres.js";
import { standInFactory } from "./hear-factory.js";
import { hear } from "./hear-verb.js";

export const ROOT = realpathSync(fileURLToPath(new URL("../../../../../../", import.meta.url)));
export const RUNNER = fileURLToPath(new URL("./hear-run.ts", import.meta.url));
export const PG = "/usr/lib/postgresql/16/bin";
export const PASSWORD = "source-secret";
export const BESIDE_THE_SANDBOX = "/var/tmp";
export const SCRATCH = "st-hear-test-";

export const CAN_HEAR = process.platform === "linux"
  && [`${PG}/initdb`, `${PG}/pg_dump`].every((tool) => existsSync(tool))
  && spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-all", "--die-with-parent", "true"]).status === 0;
export const ON_THE_BOX = { timeout: 180_000, skip: CAN_HEAR ? false : "other: hearing needs bubblewrap able to make a sandbox, and Postgres 16's tools, as the Mint box has" };

export const FIRST = "FIRST-the-merge-queue-is-on";
export const SECOND = "SECOND-the-box-was-renamed";
export const HEARD = "HEARD-last-week-already";
export const PLANTED = "PLANTED-the-open-question-again";

export const cleanups: (() => unknown)[] = [];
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

export function scratch(prefix: string, base = tmpdir()): string {
  const folder = realpathSync(mkdtempSync(join(base, `${SCRATCH}${process.pid}-${prefix}`)));
  cleanups.push(() => removeTemp(folder));
  return folder;
}

export function newIncrement(): { increment: string; pictures: string } {
  const increment = `increment_${randomBytes(6).toString("hex")}`;
  const pictures = `/tmp/qa-${increment}-pictures`;
  cleanups.push(() => removeTemp(pictures));
  return { increment, pictures };
}

export async function withEnv<T>(env: Readonly<Record<string, string | undefined>>, body: () => Promise<T>): Promise<T> {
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

export function filesUnder(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => !statSync(join(folder, name)).isDirectory());
}

export function unsetPostgres(): Record<string, undefined> {
  return Object.fromEntries([...Object.keys(process.env).filter((name) => /^PG[A-Z]+$/.test(name)), "STORYTREE_TEST_PG_URL", "STORYTREE_TEST_PG_ADMIN_URL"].map((name) => [name, undefined]));
}

export interface Proc {
  readonly pid: number;
  readonly parent: number;
  readonly born: string;
  readonly state: string;
  readonly argv: string;
  readonly env: string;
}

export function read(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

export function processes(): Proc[] {
  return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
    const stat = read(`/proc/${pid}/stat`);
    if (stat === "") return [];
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return [{ pid: Number(pid), parent: Number(rest[1]), born: rest[19]!, state: rest[0]!, argv: read(`/proc/${pid}/cmdline`).split("\0").join(" ").trim(), env: read(`/proc/${pid}/environ`) }];
  });
}

export function ofRun(mark: string, factory: string): Proc[] {
  return processes().filter((one) => one.pid !== process.pid && one.state !== "Z" && (one.env.split("\0").includes(`HEAR_TEST_RUN=${mark}`) || one.argv.includes(factory)));
}

export function under(root: number): Proc[] {
  const all = processes();
  const found: Proc[] = [];
  for (let parents = [root]; parents.length > 0;) {
    const children = all.filter((one) => parents.includes(one.parent));
    found.push(...children);
    parents = children.map(({ pid }) => pid);
  }
  return found;
}

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export interface Source {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly socket: string;
  readonly port: number;
  snapshot(): string;
}

let source: Promise<Source> | undefined;

export async function startSource(): Promise<Source> {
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

  psql("postgres", "create database storytree_template is_template true");
  psql("postgres", "create database storytree_closed allow_connections false");
  psql("postgres", "create database storytree_dropped");
  psql("postgres", "update pg_database set datconnlimit = -2 where datname = 'storytree_dropped'");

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
    const databases = psql("postgres", "select datname from pg_database where not datistemplate and datallowconn and datconnlimit <> -2 order by 1").split("\n");
    const rows = databases.flatMap((database) => {
      const tables = psql(database, "select format('%I.%I', schemaname, tablename) from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1").split("\n").filter((name) => name !== "");
      return [database, ...tables.flatMap((table) => [`${database} ${table}`, psql(database, `select t::text from ${table} t order by 1`)])];
    });
    return [psql("postgres", "select rolname, rolpassword from pg_authid order by 1"), ...rows].join("\n");
  };
  return { env: { ...unsetPostgres(), PGHOST: dir, PGPORT: String(port), PGUSER: "hear_source", STORYTREE_HOME: home }, socket: join(dir, `.s.PGSQL.${port}`), port, snapshot };
}

export async function hearing(factory: string): Promise<{ source: Source; env: Record<string, string | undefined>; mark: string; temp: string }> {
  source ??= startSource();
  const started = await source;
  const mark = randomBytes(8).toString("hex");
  const temp = scratch("hear-tmp-");
  cleanups.push(() => {
    for (const { pid } of ofRun(mark, factory)) process.kill(pid, "SIGKILL");
  });
  return { source: started, mark, temp, env: { ...started.env, STORYTREE_FACTORY: factory, TMPDIR: temp, HEAR_TEST_RUN: mark, TSX_DISABLE_CACHE: "1" } };
}

export async function refusedRun(factory: string, steps: readonly object[], path?: string): Promise<{ said: string; saved: string[] }> {
  const { env, mark, temp } = await hearing(factory);
  const { increment, pictures } = newIncrement();
  const PATH = path === undefined ? process.env["PATH"] : `${path}${delimiter}${process.env["PATH"]}`;

  const said = await refusal({ ...env, PATH }, { increment, ask: JSON.stringify(steps) });

  await waitUntil(() => ofRun(mark, factory).length === 0, 20_000, "every process of the failed run to end");
  assert.deepEqual(filesUnder(temp), []);
  return { said, saved: filesUnder(pictures).map((name) => readFileSync(join(pictures, name), "utf8")) };
}

export async function failedRun(factory: string, path?: string): Promise<string> {
  const { said, saved } = await refusedRun(factory, [{ tool: "who" }], path);
  assert.deepEqual(saved, [], `nothing is saved: ${said}`);
  return said;
}

export function fakeTools(names: readonly string[], major = 16): { path: string; used: () => string[] } {
  const folder = scratch("hear-path-");
  const log = join(folder, "used.log");
  for (const name of names) {
    const version = name === "bwrap" ? "bubblewrap 0.9.0" : `${name} (PostgreSQL) ${major}.8`;
    writeFileSync(join(folder, name), `#!/bin/sh\ncase "$1" in --version|-V) echo '${version}'; exit 0;; esac\necho "${name} $*" >> '${log}'\nexit 1\n`);
    chmodSync(join(folder, name), 0o755);
  }
  return { path: folder, used: () => read(log).split("\n").filter((line) => line !== "") };
}

export const POSTGRES_TOOLS = ["pg_dump", "pg_dumpall", "pg_restore", "psql", "initdb", "pg_ctl", "postgres", "createdb"];

export function nowhere(path: string): Record<string, string | undefined> {
  const none = scratch("hear-none-");
  return { ...unsetPostgres(), PGHOST: none, PGPORT: "1", STORYTREE_HOME: none, STORYTREE_FACTORY: none, PATH: path };
}

export function emptyFactory(): string {
  return scratch("hear-empty-");
}

export function doorFactory(): string {
  return standInFactory(scratch("hear-base-"));
}

export async function refusal(env: Record<string, string | undefined>, input: { increment: string; ask: string; factory?: string }, folder = ROOT): Promise<string> {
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

export function shims(scripts: Readonly<Record<string, string>>): string {
  const folder = scratch("hear-shim-");
  for (const [name, script] of Object.entries(scripts)) {
    writeFileSync(join(folder, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(folder, name), 0o755);
  }
  return folder;
}

export const answersVersion = (name: string) => `case "$1" in --version) exec ${PG}/${name} --version;; esac`;
