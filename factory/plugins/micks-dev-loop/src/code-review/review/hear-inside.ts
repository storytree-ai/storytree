import { type ChildProcess, spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SESSION_ENV } from "@storytree/project-and-caller/caller";

import type { Answered, Copied, Plan, Step } from "./hear.js";

export const INSIDE = fileURLToPath(import.meta.url);

const PLAN_WAIT_MS = 30_000;
const SCRATCH = "/mnt";
const FIRST_STREAM_FD = 3;
const LIBRARY_ROLE = "storytree_library";
const DOOR_ROLE = "storytree_voice";
const ISSUER = "https://hear.invalid";
const PUBLIC_URL = "https://door.invalid";
const OWNER = "user_HEAR";

interface Ran {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
  readonly all: string;
}

function ran(child: ChildProcess): Promise<Ran> {
  let out = "";
  let err = "";
  let all = "";
  child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
    out += chunk;
    all += chunk;
  });
  child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
    err += chunk;
    all += chunk;
  });
  return new Promise((done, fail) => {
    child.on("error", fail);
    child.on("close", (code) => done({ code, out, err, all }));
  });
}

function errors(said: string): string[] {
  return said.split("\n").filter((line) => /\b(error|ERROR|FATAL):/.test(line)).slice(0, 5).map((line) => line.slice(0, 300));
}

type Client = (what: string, name: "psql" | "pg_restore", args: readonly string[], input: number | string) => Promise<Ran>;

function clientOf(bin: string, env: NodeJS.ProcessEnv): Client {
  return async (what, name, args, input) => {
    const child = spawn(join(bin, name), args, { env, stdio: [typeof input === "number" ? input : "pipe", "pipe", "pipe"], windowsHide: true });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
    const said = await ran(child);
    if (said.code !== 0) throw new Error(`${what} into the copy it reads failed: ${errors(said.err).join("; ") || `exit ${said.code}`}`);
    return said;
  };
}

async function restore(copies: readonly Copied[], client: Client): Promise<void> {
  const fd = (copy: Copied) => FIRST_STREAM_FD + copies.indexOf(copy);
  const roles = await client("restoring the roles", "psql", ["-X", "-q", "-d", "postgres"], fd(copies.find(({ kind }) => kind === "roles")!));
  const faults = errors(roles.err).filter((line) => !/role ".*" already exists/.test(line));
  if (faults.length > 0) throw new Error(`restoring the roles into the copy it reads failed: ${faults.join("; ")}`);
  await Promise.all(copies.map(async (copy) => {
    if (copy.kind !== "database") return;
    const psql = ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", copy.database];
    await client(`restoring ${copy.database}`, "pg_restore", ["--create", "--exit-on-error", "-d", "postgres"], fd(copy));
    const recent = copies.find((one) => one.kind === "activity" && one.database === copy.database);
    if (recent !== undefined) await client("copying the recent activity", "psql", [...psql, "-c", "copy public.activity from stdin"], fd(recent));
    await client(`analyzing ${copy.database}`, "psql", [...psql, "-c", "analyze"], "");
  }));
}

async function signInRoles(plan: Plan, client: Client, superuser: string): Promise<{ library: string; door: string; password: string }> {
  const { out } = await client("reading the roles", "psql", ["-X", "-At", "-d", "postgres", "-c", "select rolname from pg_roles"], "");
  const held = new Set(out.split("\n"));
  const library = [LIBRARY_ROLE, plan.user].find((role) => held.has(role)) ?? superuser;
  const door = held.has(DOOR_ROLE) ? DOOR_ROLE : library;
  const password = randomBytes(24).toString("hex");
  const signIns = [...new Set([library, door])].map((role) => `alter role "${role.replaceAll('"', '""')}" login password '${password}';`);
  await client("signing the roles in", "psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "postgres"], signIns.join("\n"));
  return { library, door, password };
}

function scratchHome(plan: Plan, name: string, role: string, password: string, port: number): string {
  const home = join(SCRATCH, name);
  mkdirSync(home, { mode: 0o700 });
  const library = { location: "postgres", address: `postgres://${encodeURIComponent(role)}@127.0.0.1:${port}/postgres` };
  writeFileSync(join(home, "settings.json"), JSON.stringify({ ...plan.settings, library, factory: plan.factory }));
  writeFileSync(join(home, "auth.json"), JSON.stringify({ postgres: { key: password } }), { mode: 0o600 });
  for (const [file, text] of Object.entries(plan.files)) writeFileSync(join(home, file), text);
  return home;
}

function ownEnv(): Record<string, string> {
  return { ...Object.fromEntries(["PATH", "HOME", "LANG", "TZ"].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!] as const]))), TMPDIR: "/tmp" };
}

async function listening(server: http.Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = http.createServer();
  const port = await listening(server);
  await new Promise((done) => server.close(done));
  return port;
}

interface Door {
  call(tool: string, args: Readonly<Record<string, unknown>>, step: number): Promise<{ error: boolean; text: string }>;
  stop(): Promise<void>;
}

interface Message {
  readonly id?: number;
  readonly error?: { readonly message: string };
  readonly result?: { readonly isError?: boolean; readonly content?: readonly { readonly type: string; readonly text?: string }[] };
}

async function startDoor(plan: Plan, loader: string, cli: readonly string[], home: string): Promise<Door> {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "hear", alg: "RS256", use: "sig" };
  const keys = http.createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ keys: [jwk] })));
  const token = randomBytes(32).toString("hex");
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", loader, join(plan.factory, "plugins/voice/src/bins/voice.ts")], {
    cwd: plan.checkout,
    env: {
      ...ownEnv(), STORYTREE_HOME: home, STORYTREE_FACTORY: plan.factory, STORYTREE_CLI: JSON.stringify(cli), REPO_DIR: plan.checkout, PORT: String(port), VOICE_TOKEN: token, VOICE_WRITES: "on",
      VOICE_SIGNIN_ISSUER: ISSUER, VOICE_PUBLIC_URL: PUBLIC_URL, VOICE_OWNER_ID: OWNER, VOICE_SIGNIN_JWKS: `http://127.0.0.1:${await listening(keys)}/jwks`,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const gone = new Promise<void>((done) => child.on("close", () => done()));
  let started = "";
  await new Promise<void>((done, fail) => {
    let up = false;
    const heard = (chunk: Buffer) => {
      if (up) return;
      started = (started + String(chunk)).slice(-2000);
      if (!started.includes("voice door listening on")) return;
      up = true;
      done();
    };
    child.stdout.on("data", heard);
    child.stderr.on("data", heard);
    child.on("error", fail);
    child.on("close", (code) => fail(new Error(`the voice door did not start (exit ${code}): ${started.trim().slice(0, 600)}`)));
  });
  const bearer = () => {
    const now = Math.floor(Date.now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const signed = `${part({ alg: "RS256", kid: "hear" })}.${part({ client_id: "hear", sub: OWNER, iss: ISSUER, aud: `${PUBLIC_URL}/mcp/${token}`, iat: now - 60, exp: now + 600 })}`;
    return `Bearer ${signed}.${sign("sha256", Buffer.from(signed), privateKey).toString("base64url")}`;
  };
  return {
    async call(tool, args, step) {
      let response;
      let body;
      try {
        response = await fetch(`http://127.0.0.1:${port}/mcp/${token}`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: bearer() },
          body: JSON.stringify({ jsonrpc: "2.0", id: step, method: "tools/call", params: { name: tool, arguments: args } }),
        });
        body = await response.text();
      } catch {
        await Promise.race([gone, sleep(2000, undefined, { ref: false })]);
        throw new Error(`the voice door ${child.exitCode === null ? "gave no answer to" : `ended (exit ${child.exitCode}) before answering`} step ${step}`);
      }
      let message: Message | undefined;
      try {
        message = response.headers.get("content-type")?.startsWith("text/event-stream") === true
          ? body.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)) as Message).find(({ id }) => id === step)
          : JSON.parse(body) as Message;
      } catch {
      }
      if (message?.error !== undefined) return { error: true, text: message.error.message };
      if (message?.result === undefined) throw new Error(`the voice door refused step ${step} with HTTP ${response.status}`);
      const { content = [], isError } = message.result;
      return { error: isError === true, text: content.map((one) => (one.type === "text" ? one.text ?? "" : JSON.stringify(one))).join("\n") };
    },
    async stop() {
      keys.close();
      child.kill("SIGTERM");
      const patience = setTimeout(() => child.kill("SIGKILL"), 10_000);
      await gone;
      clearTimeout(patience);
    },
  };
}

function say(answered: Answered): Promise<void> {
  return new Promise((done) => process.stdout.write(`${JSON.stringify(answered)}\n`, () => done()));
}

async function take(plan: Plan, step: Step, at: number, door: Door, cli: readonly string[], home: string): Promise<Answered> {
  if ("tool" in step) return { at, name: step.tool, ...await door.call(step.tool, step.arguments ?? {}, at + 1) };
  const child = spawn(cli[0]!, [...cli.slice(1), ...step.storytree], { cwd: plan.checkout, env: { ...ownEnv(), STORYTREE_HOME: home, [SESSION_ENV]: "quality-hear" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const { code, all } = await ran(child);
  return { at, name: "storytree", error: code !== 0, text: all };
}

async function hearInside(plan: Plan): Promise<void> {
  const { start } = await import("@storytree/local-postgres");
  const cluster = await start({
    dataDir: join(SCRATCH, "pg"), bin: plan.bin, signIn: "superuser", owner: "quality hear",
    settings: { fsync: "off", synchronous_commit: "off", full_page_writes: "off", wal_level: "minimal", max_wal_senders: "0", max_wal_size: "256MB", max_connections: "200" },
  });
  let door: Door | undefined;
  try {
    const url = new URL(cluster.url);
    const superuser = decodeURIComponent(url.username);
    const client = clientOf(plan.bin, { ...ownEnv(), PGHOST: "127.0.0.1", PGPORT: url.port, PGUSER: superuser, PGPASSWORD: decodeURIComponent(url.password) });
    await restore(plan.copies, client);
    const roles = await signInRoles(plan, client, superuser);
    const doorHome = scratchHome(plan, "door-home", roles.door, roles.password, cluster.port);
    const stepHome = scratchHome(plan, "step-home", roles.library, roles.password, cluster.port);
    const loader = pathToFileURL(join(plan.checkout, "node_modules/tsx/dist/loader.mjs")).href;
    const cli = [process.execPath, "--import", loader, join(plan.checkout, "packages/cli/src/bins/storytree.ts")];
    door = await startDoor(plan, loader, cli, doorHome);
    for (const [at, step] of plan.steps.entries()) await say(await take(plan, step, at, door, cli, stepHome));
  } finally {
    await door?.stop();
    await cluster.stop().catch(() => undefined);
  }
}

function givenPlan(): Promise<string> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      process.stdin.destroy();
      fail(new Error("the voice door's sandbox was given no plan"));
    }, PLAN_WAIT_MS);
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("error", fail);
    process.stdin.on("end", () => {
      clearTimeout(timer);
      done(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

function isEntry(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(INSIDE);
  } catch {
    return false;
  }
}

async function main(): Promise<never> {
  let code = 0;
  try {
    await hearInside(JSON.parse(await givenPlan()) as Plan);
  } catch (error) {
    code = 1;
    await say({ failed: (error as Error).message });
  }
  process.exit(code);
}

if (isEntry()) void main();
