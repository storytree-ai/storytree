import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { VerbRefusal } from "@storytree/library/verbs";
import { factoryFolder, storytreeHome } from "@storytree/project-and-caller";

import { LEDGER_DATABASE } from "../ledger/ledger.js";
import { INSIDE } from "./hear-inside.js";
import { checkoutOf } from "./review-git.js";

export const VOICE_DOOR = "plugins/voice/src/bins/voice.ts";

export function holdsVoiceDoor(folder: string): boolean {
  return existsSync(join(folder, VOICE_DOOR));
}

export type Step = { readonly tool: string; readonly arguments?: Readonly<Record<string, unknown>> } | { readonly storytree: readonly string[] };

export type Copied = { readonly kind: "roles" } | { readonly kind: "database" | "activity"; readonly database: string };

export interface Plan {
  readonly steps: readonly Step[];
  readonly factory: string;
  readonly checkout: string;
  readonly bin: string;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly files: Readonly<Record<string, string>>;
  readonly user: string;
  readonly copies: readonly Copied[];
}

export type Answered = { readonly at: number; readonly name: string; readonly error: boolean; readonly text: string } | { readonly failed: string };

type Stream = Copied & { readonly tool: string; readonly args: readonly string[] };

const QUERY_MS = 60_000;
const MEMORY_BYTES = 6 * 2 ** 30;
const ACTIVITY_DATABASE = "storytree-activity";
const RECENT_ACTIVITY = "copy (select * from public.activity where at > now() - interval '9 days') to stdout";
const LEFT_OUT = ["media", "feedback_screenshot", "transcript*"];
const CLIENT_TOOLS = ["pg_dump", "pg_dumpall", "pg_restore", "psql"] as const;
const SERVER_TOOLS = ["initdb", "pg_ctl", "postgres"] as const;
const PACKAGED_SERVER = "/usr/lib/postgresql/16/bin";
const HIDDEN = ["/tmp", "/run", "/mnt"];
const CARRIED = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TSX_DISABLE_CACHE"];

interface Tools {
  readonly bwrap: string;
  readonly clients: Readonly<Record<(typeof CLIENT_TOOLS)[number], string>>;
  readonly bin: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function faultOf(step: unknown): string | undefined {
  if (!isObject(step)) return "is not an object";
  const { tool, storytree, arguments: given } = step;
  if (tool !== undefined && storytree !== undefined) return "gives both a tool and a storytree command";
  if (storytree !== undefined) return Array.isArray(storytree) && storytree.length > 0 && storytree.every((word) => typeof word === "string") ? undefined : "gives a storytree command that is not a list of words";
  if (typeof tool !== "string" || tool === "") return "names neither a tool nor a storytree command";
  return given === undefined || isObject(given) ? undefined : "gives arguments that are not an object";
}

function readSteps(ask: string): Step[] {
  let steps: unknown;
  try {
    steps = JSON.parse(ask);
  } catch (error) {
    throw new VerbRefusal(`the steps are not JSON: ${(error as Error).message}`);
  }
  if (!Array.isArray(steps) || steps.length === 0) throw new VerbRefusal(`give a list of steps: [{"tool":"catch_up","arguments":{…}},{"storytree":["fyi","new",…]}]`);
  const faults = steps.flatMap((step, at) => {
    const fault = faultOf(step);
    return fault === undefined ? [] : [`  step ${at + 1} ${fault}`];
  });
  if (faults.length > 0) throw new VerbRefusal(`quality hear starts nothing: each step is one of the voice door's tools or a storytree command, and these are not:\n${faults.join("\n")}`);
  return steps as Step[];
}

function doorFactory(given: string | undefined, folder: string, checkout: string): string {
  const own = join(checkout, "factory");
  const chosen = given !== undefined ? resolve(folder, given) : holdsVoiceDoor(own) ? own : factoryFolder().folder;
  if (!holdsVoiceDoor(chosen)) throw new VerbRefusal(`the factory folder ${chosen} holds no voice door: it has no ${VOICE_DOOR}`);
  return realpathSync(chosen);
}

function onPath(name: string): string | undefined {
  return (process.env["PATH"] ?? "").split(delimiter).filter((folder) => folder !== "").map((folder) => join(folder, name)).find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

function isSixteen(file: string): boolean {
  try {
    return /\(PostgreSQL\) 16\b/.test(execFileSync(file, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000, windowsHide: true }));
  } catch {
    return false;
  }
}

function findTools(): Tools {
  const bwrap = onPath("bwrap");
  const clients = CLIENT_TOOLS.map((name) => [name, onPath(name)] as const);
  const initdb = onPath("initdb");
  const bin = [...(initdb === undefined ? [] : [dirname(initdb)]), PACKAGED_SERVER].find((folder) => SERVER_TOOLS.every((name) => existsSync(join(folder, name))) && isSixteen(join(folder, "postgres")));
  const sixteen = clients.every(([, file]) => file !== undefined && isSixteen(file)) && bin !== undefined;
  if (bwrap === undefined || !sixteen) {
    const missing = [
      ...(bwrap === undefined ? ["bubblewrap (bwrap)"] : []),
      ...(sixteen ? [] : [`Postgres 16's tools (${CLIENT_TOOLS.join(", ")} on the PATH, and ${SERVER_TOOLS.join(", ")})`]),
    ];
    throw new VerbRefusal(`quality hear runs on the Mint box, and this computer is missing ${missing.join(" and ")}`);
  }
  return { bwrap, clients: Object.fromEntries(clients) as Tools["clients"], bin: bin! };
}

function errorLines(said: string): string {
  return said.split("\n").filter((line) => /\b(error|ERROR|FATAL):/.test(line)).slice(0, 5).map((line) => line.slice(0, 300)).join("; ");
}

function readOnly(): NodeJS.ProcessEnv {
  return { ...process.env, PGOPTIONS: `${process.env["PGOPTIONS"] ?? ""} -c default_transaction_read_only=on`.trim() };
}

function copyStreams(tools: Tools): Stream[] {
  const query = (database: string, sql: string): string[] => {
    try {
      return execFileSync(tools.clients.psql, ["-X", "-w", "-At", "-v", "ON_ERROR_STOP=1", "-d", database, "-c", sql], { env: readOnly(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: QUERY_MS, windowsHide: true }).split("\n").filter((line) => line !== "");
    } catch (error) {
      throw new VerbRefusal(`the voice door run failed: the databases it would copy could not be read: ${errorLines(String((error as { stderr?: unknown }).stderr ?? "")) || (error as Error).message}`);
    }
  };
  const databases = query("postgres", `select datname from pg_database where datname like 'storytree%' and not datistemplate and datallowconn and datconnlimit <> -2 and datname <> '${LEDGER_DATABASE}' order by 1`);
  const activity = databases.includes(ACTIVITY_DATABASE) && query(ACTIVITY_DATABASE, "select to_regclass('public.activity') is not null")[0] === "t";
  return [
    { kind: "roles", tool: tools.clients.pg_dumpall, args: ["-w", "--roles-only", "--no-role-passwords"] },
    ...databases.map((database): Stream => ({
      kind: "database",
      database,
      tool: tools.clients.pg_dump,
      args: ["-w", "-Fc", "-Z0", "-d", database, ...[...LEFT_OUT, ...(activity && database === ACTIVITY_DATABASE ? ["activity"] : [])].map((table) => `--exclude-table-data=${table}`)],
    })),
    ...(activity ? [{ kind: "activity" as const, database: ACTIVITY_DATABASE, tool: tools.clients.psql, args: ["-X", "-w", "-q", "-v", "ON_ERROR_STOP=1", "-d", ACTIVITY_DATABASE, "-c", RECENT_ACTIVITY] }] : []),
  ];
}

function homeRead(): Pick<Plan, "settings" | "files" | "user"> {
  const home = storytreeHome();
  const read = (name: string): string | undefined => {
    try {
      return readFileSync(join(home, name), "utf8");
    } catch {
      return undefined;
    }
  };
  const settings = JSON.parse(read("settings.json") ?? "{}") as { library?: { address?: string } };
  let user = "";
  try {
    user = decodeURIComponent(new URL(settings.library?.address ?? "").username);
  } catch {
  }
  const files = Object.fromEntries(["machine.json", "approved-trunks.json"].flatMap((name) => {
    const text = read(name);
    return text === undefined ? [] : [[name, text] as const];
  }));
  return { settings, files, user };
}

function savingFolder(increment: string): string {
  const folder = `/tmp/qa-${increment}-pictures`;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const held = lstatSync(folder);
  if (!held.isDirectory() || held.uid !== process.getuid!()) throw new VerbRefusal(`${folder} is not a folder of yours, so nothing is saved there`);
  chmodSync(folder, 0o700);
  return folder;
}

function sandboxArgs(plan: Plan): string[] {
  const under = (folder: string) => HIDDEN.some((tree) => folder === tree || folder.startsWith(`${tree}/`));
  const sockets = (process.env["PGHOST"] ?? "").split(",").filter((host) => host.startsWith("/") && existsSync(host)).map((host) => realpathSync(host)).filter((host) => !under(host));
  const needed = [...new Set([plan.checkout, plan.factory, checkoutOf(dirname(INSIDE))])].filter(under);
  return [
    "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc",
    "--tmpfs", "/run", "--dir", "/run/postgresql", "--tmpfs", "/tmp", "--size", String(MEMORY_BYTES), "--tmpfs", "/mnt",
    ...sockets.flatMap((folder) => ["--tmpfs", folder]),
    ...needed.flatMap((folder) => ["--ro-bind", folder, folder]),
    "--unshare-all", "--die-with-parent", "--new-session", "--chdir", plan.checkout,
    process.execPath, "--import", import.meta.resolve("tsx"), INSIDE,
  ];
}

interface Saved {
  readonly file: string;
  readonly error: boolean;
}

function running(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

async function* linesOf(output: Readable): AsyncGenerator<string> {
  let held: string[] = [];
  for await (const chunk of output.setEncoding("utf8")) {
    const [first, ...rest] = (chunk as string).split("\n");
    held.push(first!);
    for (const next of rest) {
      yield held.join("");
      held = [next];
    }
  }
  const last = held.join("");
  if (last !== "") yield last;
}

async function inSandbox(tools: Tools, plan: Plan, streams: readonly Stream[], folder: string): Promise<Saved[]> {
  const env = Object.fromEntries(CARRIED.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]] as const])));
  const sandbox = spawn(tools.bwrap, sandboxArgs(plan), { env, stdio: ["pipe", "pipe", "pipe", ...streams.map(() => "pipe" as const)], windowsHide: true });
  const dumps: ChildProcess[] = [];
  const saved: Saved[] = [];
  let failed: string | undefined;
  let said = "";
  const stop = () => {
    for (const child of [sandbox, ...dumps]) if (running(child)) child.kill("SIGKILL");
  };
  try {
    const ended = new Promise<number | string | null>((done) => {
      sandbox.on("error", (error) => done(error.message));
      sandbox.on("close", (code, signal) => done(code ?? signal));
    });
    sandbox.stderr!.on("data", (chunk) => { said = (said + String(chunk)).slice(-4000); });
    sandbox.stdin!.on("error", () => undefined);
    sandbox.stdin!.end(JSON.stringify(plan));
    const copies = streams.map(({ tool, args }, at) => {
      const dump = spawn(tool, args, { env: readOnly(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      dumps.push(dump);
      let complaint = "";
      dump.stderr.on("data", (chunk) => { complaint = (complaint + String(chunk)).slice(-4000); });
      const done = new Promise<string | undefined>((settle) => {
        dump.on("error", (error) => settle(error.message));
        dump.on("close", (code, signal) => {
          if (code !== 0 && !dump.killed && running(sandbox) && errorLines(complaint) !== "") sandbox.kill("SIGKILL");
          settle(code === 0 || dump.killed ? undefined : `${args.includes("-d") ? args[args.indexOf("-d") + 1] : "the roles"}: ${errorLines(complaint) || `ended ${code ?? signal}`}`);
        });
      });
      void pipeline(dump.stdout, sandbox.stdio[3 + at] as Writable).catch(() => undefined);
      return done;
    });
    const run = randomBytes(3).toString("hex");
    for await (const line of linesOf(sandbox.stdout!)) {
      let answer: Answered;
      try {
        answer = JSON.parse(line) as Answered;
      } catch {
        failed ??= "an answer came back cut short";
        continue;
      }
      if ("failed" in answer) {
        failed = answer.failed;
        continue;
      }
      const file = join(folder, `heard-${run}-${answer.at + 1}-${answer.name.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 60)}.txt`);
      writeFileSync(file, answer.text, { mode: 0o600, flag: "wx" });
      saved.push({ file, error: answer.error });
    }
    const code = await ended;
    if (code !== 0 || failed !== undefined) stop();
    const complaints = (await Promise.all(copies)).filter((one) => one !== undefined);
    if (code !== 0 || failed !== undefined || complaints.length > 0) {
      const reasons = [...(failed === undefined ? [] : [failed]), ...complaints.map((one) => `copying: ${one}`)];
      const why = reasons.length > 0 ? reasons : [`its sandbox ended (${code}): ${errorLines(said) || said.split("\n").filter((line) => line.startsWith("bwrap:")).join("; ")}`];
      throw new VerbRefusal(`the voice door run failed: ${why.join("\n")}`);
    }
    return saved;
  } finally {
    stop();
  }
}

export async function hear({ increment, ask, factory }: { readonly increment: string; readonly ask: string; readonly factory?: string | undefined }, folder: string): Promise<string> {
  const steps = readSteps(ask);
  if (!/^increment_[0-9a-f]+$/.test(increment)) throw new VerbRefusal(`${increment} is no increment's id`, { misuse: true });
  const checkout = realpathSync(checkoutOf(folder));
  const door = doorFactory(factory, folder, checkout);
  const tools = findTools();
  const started = Date.now();
  const streams = copyStreams(tools);
  const plan: Plan = { steps, factory: door, checkout, bin: tools.bin, ...homeRead(), copies: streams.map(({ tool: _, args: __, ...copied }) => copied) };
  const saved = await inSandbox(tools, plan, streams, savingFolder(increment));
  return [
    `Heard ${saved.length} step${saved.length === 1 ? "" : "s"} through the voice door of ${door}, on storytree at ${checkout}, on a copy of ${streams.filter(({ kind }) => kind === "database").length} databases that ended with the run (${Math.round((Date.now() - started) / 1000)} s).`,
    "Left out of the copy: the QA ledger, and the rows of session transcripts, of pictures (media and feedback screenshots) and of activity older than 9 days.",
    "Saved for this account alone, in the steps' order:",
    ...saved.map(({ file, error }) => `  ${file}${error ? "  (error)" : ""}`),
    "Judge each file's text against his words. It stays on this box: never commit it, send it anywhere or print it whole.",
  ].join("\n");
}
