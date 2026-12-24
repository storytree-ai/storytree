import { chmod, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
import type pg from "pg";

import type { PrepLeaseGuard } from "./question-prep.js";
import { PREP_FAMILIES } from "../verbs.js";

useStoryKinds(feedbackKinds);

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
        await db.query("DELETE FROM lease_tickets WHERE key LIKE 'question-prep%' AND pid = $1", [process.pid]);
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

export async function withPoolRecord(projects: readonly { name: string; checkout?: string }[], body: () => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "pool-record-"));
  const file = path.join(dir, "agent-pool.json");
  await writeFile(file, JSON.stringify({ machine: "test", projects }));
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
  const arc = await library.createArc({ title: "Email", intent: "Send mail", endState: "Mail is sent" });
  const ids: string[] = [];
  for (const title of titles) ids.push((await library.raiseQuestion({ ...ASK, arc: arc.id, title })).id);
  return ids as { -readonly [K in keyof T]: string };
}

export async function leaseKeysOf(db: pg.Pool, ...questions: string[]): Promise<string[]> {
  const held = await db.query<{ key: string }>("SELECT key FROM lease_tickets WHERE key LIKE 'question-prep%' AND key LIKE ANY($1)", [questions.map((question) => `%${question}%`)]);
  return held.rows.map(({ key }) => key).sort();
}

export const journalsOf = async (dir: string): Promise<{ name: string; questions: string[]; unit: string; leaseTicket?: string }[]> => Promise.all((await readdir(dir)).filter((file) => file.endsWith(".questions.json")).sort().map(async (file) => ({ name: file.replace(/\.questions\.json$/, ""), ...(JSON.parse(await readFile(path.join(dir, file), "utf8")) as { questions: string[]; unit: string; leaseTicket?: string }) })));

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
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = `${bin}${path.delimiter}${saved.PATH ?? ""}`;
  process.env.HOME = root;
  try {
    await body({ dir, home: root, path: process.env.PATH, argv: () => readFile(path.join(root, "argv"), "utf8").then((text) => text.split("\n").slice(0, -1), () => []) });
  } finally {
    if (saved.PATH === undefined) delete process.env.PATH;
    else process.env.PATH = saved.PATH;
    if (saved.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = saved.HOME;
    await removeTemp(root);
  }
}

export const RECORD_ARGV = 'printf \'%s\\n\' "$@" > "$HOME/argv"';
