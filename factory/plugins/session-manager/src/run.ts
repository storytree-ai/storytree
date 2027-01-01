import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LeaseOutage, takeLease, type TakeLeaseOptions } from "@storytree/leases";
import { HEALTH_STEP } from "./health.js";
import { poolConfig } from "./pool-config.mjs";
import { MANAGER_RUN_LEASE, takeWakes, type Wake } from "./wakes.mjs";

export interface RunOptions {
  readonly instructions: string;
  readonly runsDir: string;
  readonly runLane: readonly string[];
  readonly repoDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly now: Date;
  readonly home?: string;
  readonly lanesDir?: string;
  readonly tell?: (title: string, what: string, about: string) => void;
  readonly projects?: readonly Project[];
  readonly overnightLog?: string;
  readonly kind?: RunKind;
  readonly carried?: readonly Wake[];
}

export type RunKind = "scheduled" | "woken";

export interface RunLease {
  release(): Promise<void>;
}

export type TakeRunLease = () => Promise<RunLease | undefined>;

export interface Project {
  readonly name: string;
  readonly checkout?: string;
}

export function managerRunLane(lanesDir: string): string[] {
  return ["bash", path.join(lanesDir, "run-lane.sh"), "--manager"];
}

export function boxProjects(where: { home?: string; env?: NodeJS.ProcessEnv } = {}): readonly Project[] {
  return poolConfig(where).projects;
}

export function projectsBrief(projects: readonly Project[], repoDir: string): string {
  const others = projects.filter((project) => project.name !== "storytree" && project.checkout);
  if (!others.length) return "";
  const listed = [{ name: "storytree", checkout: repoDir }, ...others].map((project) => `- ${project.name}, in ${project.checkout}`).join("\n");
  const example = others[0]!.checkout;
  return [
    "THE PROJECTS THE BOX NAMES (the pool's configuration, ~/.storytree/agent-pool.json): the pool offers each one's ready work, so you read and drive each one's plan.",
    listed,
    "What this brief has you read and act on is storytree's, and stays as it is for storytree. For each other project, take the same plan reads in its checkout, where the `storytree` command (~/.local/bin) reads that project's library: " +
      `${["workspace stale", "arc status --since <the same time>", "question list", "arc waits"].map((read) => `\`cd ${example} && storytree ${read}\``).join(", ")}. ` +
      "Act on its rows by the same rules (SESSIONS AND CLAIMS, STALE WAITS AND HOLDS, the arc pass, OWNER ITEMS INTO THE LIBRARY), and take every action on one of its records (a release, an unwait, a close, a wait, a question) from its checkout, so it lands in that project's library, never in storytree's. " +
      "Pool health, machine health and the scheduled processes (RUN WHAT IS DUE) are storytree's and the box's alone: read them once, from storytree's checkout.",
    "In the log and the report, name each line and each Arcs row by its project (\"storytree-website: …\"); storytree's read as before. A project whose reads fail is a Concern, with the error.",
  ].join("\n\n");
}

export function runEnvironment(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const dirs = [path.dirname(process.execPath), path.join(home, ".local", "bin"), ...(env.PATH ?? "/usr/bin:/bin").split(path.delimiter)];
  return { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "3600000", ...env, PATH: [...new Set(dirs.filter(Boolean))].join(path.delimiter) };
}

export function checkoutProject(repoDir: string): string {
  try {
    const { project } = JSON.parse(readFileSync(path.join(repoDir, ".storytree", "project.json"), "utf8")) as { project?: unknown };
    return typeof project === "string" && project !== "" ? project : "storytree";
  } catch {
    return "storytree";
  }
}

export function tellOwner(repoDir: string, env: NodeJS.ProcessEnv) {
  return (title: string, what: string, about: string) => {
    const told = spawnSync("pnpm", ["-s", "storytree", "fyi", "new", "--title", title, "--what", what, "--about", about, "--reason", "broken", "--project", checkoutProject(repoDir)], { cwd: repoDir, env, encoding: "utf8" });
    if (told.status !== 0) console.error(`could not tell the owner (${told.error?.message ?? (told.stderr || "").trim()}): ${title}`);
  };
}

export function runFiles(runsDir: string, now: Date) {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const at = (suffix: string) => path.join(runsDir, `manager-run-${stamp}.${suffix}`);
  return { brief: at("brief.md"), log: at("log"), err: at("err"), ended: at("ended") };
}

export function managerBrief(instructions: string, now: Date, projects: string = "", kind: RunKind = "scheduled"): string {
  const body = instructions.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();
  const heading = kind === "woken" ? "A session manager run on the Mint box, woken by the watcher" : "A scheduled session manager run on the Mint box";
  return `# ${heading} (${now.toISOString()})\n\n${body}\n${projects ? `\n${projects}\n` : ""}\n${HEALTH_STEP}\n`;
}

export function wakesBrief(wakes: readonly Wake[]): string {
  if (wakes.length === 0) return "";
  return [
    "WAKES (the watcher saw a claim blocking work and woke the manager; a wake it could not run on is carried here by the next run)",
    wakes.map((wake) => `- ${wake.at}: ${wake.reason}`).join("\n"),
    "Judge each blocked claim as SESSIONS AND CLAIMS says, and say in your log paragraph what you did about each.",
  ].join("\n\n");
}

interface PrepAttemptJournal {
  readonly questions?: readonly string[];
  readonly outcome?: {
    readonly state?: string;
    readonly reason?: string;
    readonly sessionId?: string;
    readonly diagnostic?: string;
    readonly questions?: readonly string[];
  };
  readonly surfacedQuestions?: readonly string[];
  readonly resolvedAt?: string;
}

function questionPrepBrief(lanesDir: string): string {
  const dir = path.join(lanesDir, "question-prep");
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".questions.json")).sort();
  } catch {
    return "";
  }
  const concerns: string[] = [];
  const standing: string[] = [];
  for (const file of names) {
    try {
      const journal = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as PrepAttemptJournal;
      const outcome = journal.outcome;
      if (outcome?.state !== "failed" || journal.resolvedAt !== undefined) continue;
      const run = file.slice(0, -".questions.json".length);
      const questions = outcome.questions ?? journal.questions ?? [];
      const surfaced = new Set(journal.surfacedQuestions ?? []);
      const line = `- ${run}: ${outcome.reason ?? "question prep failed"}; session ${outcome.sessionId ?? "unavailable"}; diagnostic ${outcome.diagnostic ?? "unavailable"}; questions ${questions.join(", ")}`;
      if (questions.some((question) => !surfaced.has(question))) concerns.push(line);
      else standing.push(line);
    } catch {
      continue;
    }
  }
  if (concerns.length === 0 && standing.length === 0) return "";
  return ["QUESTION PREP ATTEMPTS", "Concerns:", ...(concerns.length === 0 ? ["- None."] : concerns), "Standing:", ...(standing.length === 0 ? ["- None."] : standing)].join("\n\n");
}

export function startRun(options: RunOptions): { readonly code: number; readonly files: ReturnType<typeof runFiles> } {
  mkdirSync(options.runsDir, { recursive: true });
  const files = runFiles(options.runsDir, options.now);
  const home = options.home ?? os.homedir();
  const additions = [projectsBrief(options.projects ?? [], options.repoDir), wakesBrief(options.carried ?? []), questionPrepBrief(options.lanesDir ?? path.join(home, "storytree-lanes"))].filter((one) => one !== "").join("\n\n");
  writeFileSync(files.brief, managerBrief(options.instructions, options.now, additions, options.kind));
  const [command = "", ...args] = options.runLane;
  const env = runEnvironment(options.env, home);
  const logSize = options.overnightLog ? sizeOf(options.overnightLog) : 0;
  const ran = spawnSync(command, [...args, files.brief, files.log, files.err], { cwd: options.repoDir, env, stdio: ["ignore", "inherit", "inherit"] });
  const code = ran.status ?? 1;
  noteMissingEngine(options, env, files, code);
  if (options.overnightLog && sizeOf(options.overnightLog) <= logSize) noteSilentRun(options.overnightLog, options.now, files, code);
  writeFileSync(files.ended, `${code}\n`);
  return { code, files };
}

function sizeOf(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}

function noteSilentRun(overnightLog: string, now: Date, files: ReturnType<typeof runFiles>, code: number) {
  const existing = existsSync(overnightLog) ? readFileSync(overnightLog, "utf8") : "";
  const gap = existing === "" ? "" : existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  appendFileSync(overnightLog, `${gap}(Session manager on the Mint box, ${now.toISOString()}, written by its launcher) The run ended with exit ${code} without writing its paragraph; its log is ${files.log} and its error output ${files.err}.\n`);
}

function noteMissingEngine(options: RunOptions, env: NodeJS.ProcessEnv, files: ReturnType<typeof runFiles>, code: number) {
  const mark = path.join(options.runsDir, "engine-missing");
  const errors = existsSync(files.err) ? readFileSync(files.err, "utf8") : "";
  const engine = /spawn (\S+) ENOENT/.exec(errors)?.[1];
  if (!engine) {
    if (code === 0) rmSync(mark, { force: true });
    return;
  }
  const what = `no ${engine} engine: run-lane.sh could not find \`${engine}\` on PATH (${env.PATH}), so the session manager did not run (exit ${code}). ` +
    `Put ${engine} on that PATH (claude installs to ~/.local/bin), then \`systemctl --user start session-manager.service\` to check.`;
  appendFileSync(files.log, `${options.now.toISOString()} session manager run: ${what}\n`);
  console.error(what);
  if (existsSync(mark)) return;
  writeFileSync(mark, `${files.err}\n`);
  (options.tell ?? tellOwner(options.repoDir, env))(`The box's session manager cannot find ${engine}`, `${options.now.toISOString()}: ${what}`, files.err);
}

export function managerRunLease(options: { db: TakeLeaseOptions["db"]; key?: string; kind: RunKind; machine?: string; pid?: number }): TakeRunLease {
  const { db, key = MANAGER_RUN_LEASE, kind, machine = os.hostname(), pid = process.pid } = options;
  return () => takeLease({ db, key, capacity: 1, policy: "refuse", holder: { reason: `a ${kind} session manager run`, machine, pid } });
}

export async function managedRun(options: RunOptions & { readonly kind: RunKind; readonly take: TakeRunLease; readonly wakes: string; readonly say?: (line: string) => void }) {
  const { take, wakes, say = () => {}, ...run } = options;
  let lease: RunLease | undefined;
  let outage: string | undefined;
  try {
    lease = await take();
    if (!lease) return { refused: true as const };
  } catch (error) {
    if (!(error instanceof LeaseOutage)) throw error;
    if (run.kind === "woken") {
      say(`${run.now.toISOString()} session manager run: the lease core cannot be reached, so no woken run started; its wakes stay written down (${error.message})`);
      return { outage: true as const };
    }
    outage = `${run.now.toISOString()} session manager run: the lease core cannot be reached, so this run went on without the manager-run lease (${error.message})`;
    say(outage);
  }
  try {
    const ran = startRun({ ...run, carried: await takeWakes(wakes) });
    if (outage) appendFileSync(ran.files.log, `${outage}\n`);
    return ran;
  } finally {
    await lease?.release();
  }
}
