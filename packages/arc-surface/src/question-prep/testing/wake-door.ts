import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path from "node:path";

import * as leaseCore from "@storytree/leases";
import { connect, useStoryKinds, type Library } from "@storytree/library";
import { feedbackKinds } from "@storytree/surface-feedback/kinds";
import type { DoorWords, Verb, VerbInputs } from "@storytree/library/verbs";
import { withLibrary } from "@storytree/library/testing/pg";
import { testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { openActivityLog, type ActivityLog } from "@storytree/session-management/activity";
import type { SessionVerbContext } from "@storytree/session-management/activity/verbs";
import { SCHEDULE_VERBS } from "@storytree/session-management/schedules/verbs";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";
import type pg from "pg";

import type { PrepLeaseGuard } from "./question-prep.js";
import { PREP_FAMILIES } from "../verbs.js";

useStoryKinds(feedbackKinds);

export const ENGINE_SLOTS = "engine-slots";

export const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

export const verbNamed = (name: string): Verb<VerbInputs, SessionVerbContext> => [...SCHEDULE_VERBS, ...PREP_FAMILIES[0]!.verbs].find((one) => "name" in one.command && one.command.name === name)!;

export const ran = verbNamed("ran");

export const prepWake = verbNamed("prep-wake");

export const PROCESS = { description: "A routine", statement: "S", trigger: "When due", steps: "1. Do it", surfaces: "The box", failureModes: "None" };

export async function withRunner(body: (context: SessionVerbContext & { server: NonNullable<SessionVerbContext["server"]> }, library: Library, log: ActivityLog) => Promise<void>): Promise<void> {
  const server = await connect({ url: testServerUrl() });
  try {
    await withLibrary(async (library) => {
      const log = await openActivityLog(testServerUrl());
      try {
        await body({ library, log, server, project: library.name, session: "runner", harness: "claude-code", folder: process.cwd() }, library, log);
      } finally {
        await log.close();
        const db = await leaseCore.leasesPool(server);
        await db.query("DELETE FROM lease_tickets WHERE (key LIKE 'question-prep%' OR key = $1) AND pid = $2", [ENGINE_SLOTS, process.pid]);
      }
    });
  } finally {
    await server.close();
  }
}

export function realLeaseGuard(db: pg.Pool, machine: string, beforeRelease?: (ticket: string) => Promise<void>): PrepLeaseGuard {
  return {
    takeLease: (run) => leaseCore.takeLease({
      db,
      key: `question-prep:${run.questions[0]}`,
      capacity: 1,
      policy: "refuse",
      reap: false,
      holder: { reason: run.unit ?? run.name, machine, pid: process.pid, session: `${machine}-prep` },
      alive: () => true,
    }),
    releaseLease: async (ticket) => {
      await beforeRelease?.(ticket);
      await leaseCore.releaseLease(db, ticket);
    },
  };
}

export async function withPoolRecord(projects: readonly { name: string; checkout?: string }[], body: () => Promise<void>, policy: Readonly<Record<string, unknown>> = {}): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "pool-record-"));
  const file = path.join(dir, "agent-pool.json");
  await writeFile(file, JSON.stringify({ machine: "test", lanes: "~/storytree-lanes", projects, ...policy }));
  const saved = process.env.AGENT_POOL_CONFIG;
  process.env.AGENT_POOL_CONFIG = file;
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env.AGENT_POOL_CONFIG;
    else process.env.AGENT_POOL_CONFIG = saved;
    await removeTemp(dir);
  }
}

export const ASK = { stakes: "Cost", statement: "Which provider?", context: "We send mail", options: "1. Mailgun 2. SES", recommendation: "Mailgun" };

export async function raiseOpen<const T extends readonly string[]>(library: Library, ...titles: T): Promise<{ -readonly [K in keyof T]: string }> {
  const arc = await workRecords(library).createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
  const ids: string[] = [];
  for (const title of titles) ids.push((await workRecords(library).raiseQuestion({ ...ASK, arc: arc.id, title })).id);
  return ids as { -readonly [K in keyof T]: string };
}

export interface DoorJournal {
  name: string;
  questions: string[];
  unit: string;
  leaseTicket?: string;
  route?: string;
  outcome?: { state: string };
  withdrawn?: { at: string; reason: string };
}

export const journalsOf = async (dir: string): Promise<DoorJournal[]> => Promise.all((await readdir(dir)).filter((file) => file.endsWith(".questions.json")).sort().map(async (file) => ({ name: file.replace(/\.questions\.json$/, ""), ...(JSON.parse(await readFile(path.join(dir, file), "utf8")) as Omit<DoorJournal, "name">) })));

export const NOT_WINDOWS = process.platform === "win32" ? "platform:win32: the prep launcher runs a shell script as systemd-run on the Mint box" : false;

export const PREP_PROCESS = "process_04f988e3237f";

export async function withFakeSystemdRun(script: string, body: (box: { dir: string; argv: () => Promise<string[]>; home: string; path: string }) => Promise<void>, onTheBox = true): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "prep-wake-fake-"));
  const bin = path.join(root, "bin");
  const dir = path.join(root, "prep");
  await mkdir(bin);
  if (onTheBox) {
    await mkdir(path.join(root, "storytree-lanes"));
    await writeFile(path.join(root, "storytree-lanes", "run-lane.sh"), "#!/bin/sh\n");
  }
  await writeFile(path.join(bin, "systemd-run"), `#!/bin/sh\n${script}\n`);
  await chmod(path.join(bin, "systemd-run"), 0o755);
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, AGENT_POOL_CONFIG: process.env.AGENT_POOL_CONFIG, LANES_DIR: process.env.LANES_DIR };
  delete process.env.AGENT_POOL_CONFIG;
  delete process.env.LANES_DIR;
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ""}`;
  process.env.HOME = root;
  try {
    await body({ dir, home: root, path: process.env.PATH, argv: () => readFile(path.join(root, "argv"), "utf8").then((text) => text.split("\n").slice(0, -1), () => []) });
  } finally {
    if (saved.PATH === undefined) delete process.env.PATH;
    else process.env.PATH = saved.PATH;
    if (saved.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = saved.HOME;
    if (saved.AGENT_POOL_CONFIG === undefined) delete process.env.AGENT_POOL_CONFIG;
    else process.env.AGENT_POOL_CONFIG = saved.AGENT_POOL_CONFIG;
    if (saved.LANES_DIR === undefined) delete process.env.LANES_DIR;
    else process.env.LANES_DIR = saved.LANES_DIR;
    await removeTemp(root);
  }
}

export const RECORD_ARGV = 'printf \'%s\\n\' "$@" > "$HOME/argv"';

export async function withFakeSystemctl(home: string): Promise<{ stops(): Promise<string[]>; refuseStops(refuse: boolean): Promise<void> }> {
  const bin = path.join(home, "bin", "systemctl");
  await writeFile(bin, [
    "#!/bin/sh",
    'printf \'%s\\n\' "$*" >> "$HOME/systemctl-calls"',
    'case "$2" in',
    '  is-active) if grep -qxF "$3" "$HOME/stopped" 2>/dev/null; then echo inactive; else echo active; fi ;;',
    '  stop) if [ -e "$HOME/stop-fails" ]; then echo "Failed to stop $3" >&2; exit 1; fi; echo "$3" >> "$HOME/stopped" ;;',
    "esac",
    "",
  ].join("\n"));
  await chmod(bin, 0o755);
  return {
    stops: () => readFile(path.join(home, "systemctl-calls"), "utf8").then((text) => text.split("\n").filter((line) => line.startsWith("--user stop ")), () => []),
    refuseStops: (refuse) => (refuse ? writeFile(path.join(home, "stop-fails"), "") : rm(path.join(home, "stop-fails"), { force: true })),
  };
}

export async function queueForSlot(db: pg.Pool, attempt: string, ticket: { readonly held?: boolean; readonly machine?: string } = {}): Promise<string> {
  const { rows } = await db.query<{ ticket: number }>(
    "INSERT INTO lease_tickets (key, session, reason, machine, pid, held_at) VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() END) RETURNING ticket",
    [ENGINE_SLOTS, null, `a lane started from the command line: ${attempt}.brief.md`, ticket.machine ?? os.hostname(), process.pid, ticket.held === true],
  );
  return String(rows[0]!.ticket);
}

export async function withCloudPrep(home: string, projects: readonly { name: string; checkout?: string }[], body: (fired: string[]) => Promise<void>, onFire: () => Promise<void> = async () => undefined): Promise<void> {
  await mkdir(path.join(home, ".storytree"), { recursive: true });
  await writeFile(path.join(home, ".storytree", "secrets.json"), JSON.stringify({ CLOUD_TRIGGER_TOKEN: "sk-ant-oat01-test" }));
  const fired: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, init?: { readonly body?: unknown }) => {
    fired.push((JSON.parse(String(init?.body)) as { text: string }).text);
    await onFire();
    return new Response(JSON.stringify({ claude_code_session_id: `session_${fired.length}` }), { status: 200 });
  }) as typeof fetch;
  try {
    await withPoolRecord(projects, () => body(fired), { cloud: { enabled: true, cap: 3, trigger: "trig_test" }, engines: { claude: { active: true } } });
  } finally {
    globalThis.fetch = real;
  }
}

export function cuttingOffOnce(server: NonNullable<SessionVerbContext["server"]>, after: () => boolean): NonNullable<SessionVerbContext["server"]> {
  let cut = false;
  const over = <T extends object>(target: T, name: PropertyKey, replacement: unknown): T => new Proxy(target, {
    get(of, key) {
      if (key === name) return replacement;
      const value: unknown = Reflect.get(of, key);
      return typeof value === "function" ? value.bind(of) : value;
    },
  });
  const real = server as unknown as { ownDatabase(...args: unknown[]): Promise<pg.Pool> };
  return over(server, "ownDatabase", async (...args: unknown[]) => {
    const pool = await real.ownDatabase(...args);
    return over(pool, "query", (...query: unknown[]) => {
      if (!cut && after()) {
        cut = true;
        return Promise.reject(new Error("terminating connection due to administrator command"));
      }
      return (pool.query as (...all: unknown[]) => unknown).apply(pool, query);
    });
  });
}
