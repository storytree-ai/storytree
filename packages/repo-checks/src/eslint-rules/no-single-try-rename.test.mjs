import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-single-try-rename";
const CASE = "packages/x/src/case.ts";

const source = (...lines) => `${lines.join("\n")}\n`;
const refused = (name, code, ...at) => ({ name, code, file: CASE, at });
const passes = (name, code, file = CASE) => ({ name, code, file, at: [] });

const WRITE_THEN_RENAME = source(
  `import { mkdirSync, writeFileSync, renameSync } from "node:fs";`,
  `function keep(home: string, machine: string, trunks: readonly string[]): void {`,
  `  try {`,
  `    mkdirSync(home, { recursive: true });`,
  `    const file = path.join(home, APPROVALS_FILE);`,
  "    const temp = `${file}.${process.pid}.tmp`;",
  "    writeFileSync(temp, `${JSON.stringify({ machine, trunks }, null, 2)}\\n`);",
  `    renameSync(temp, file);`,
  `  } catch {`,
  `  }`,
  `}`,
);

const PROMISED_WRITE_THEN_RENAME = source(
  `import { mkdir, rename, writeFile } from "node:fs/promises";`,
  `async function keepSurvey(file: string, kept: KeptSurvey): Promise<void> {`,
  `  try {`,
  `    await mkdir(path.dirname(file), { recursive: true });`,
  "    const writing = `${file}.${process.pid}.${Date.now()}.tmp`;",
  `    await writeFile(writing, JSON.stringify(kept));`,
  `    await rename(writing, file);`,
  `  } catch {}`,
  `}`,
);

const STAGE_TOOLS = source(
  `import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";`,
  `export function stageTools(installDir: string, home: string, arch: Architecture, platform: NodeJS.Platform = process.platform): InstalledTools {`,
  `  const installed = verifyPayload(installDir, arch, platform);`,
  `  const build = createHash("sha256").update(readFileSync(path.join(installed.dir, "payload.json"))).digest("hex").slice(0, 16);`,
  `  const dir = path.join(home, "app-tools", build);`,
  `  const whole = (): boolean => {`,
  `    try { verifyTools(dir, arch, platform); return true; } catch { return false; }`,
  `  };`,
  `  if (!whole()) {`,
  "    const next = `${dir}.next-${process.pid}`;",
  `    rmSync(next, { recursive: true, force: true });`,
  `    mkdirSync(path.dirname(dir), { recursive: true });`,
  `    cpSync(installed.dir, next, { recursive: true });`,
  `    if (existsSync(dir)) {`,
  "      const old = `${dir}.old-${process.pid}`;",
  `      renameSync(dir, old);`,
  `      rmSync(old, { recursive: true, force: true });`,
  `    }`,
  `    try { renameSync(next, dir); } catch (error) {`,
  `      rmSync(next, { recursive: true, force: true });`,
  `      if (!whole()) throw error;`,
  `    }`,
  `    verifyTools(dir, arch, platform);`,
  `  }`,
  `  return toolsIn(dir, installed.app, platform);`,
  `}`,
);

const REFRESH_TOOLS = source(
  `import { cpSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";`,
  `export function refreshTools(installDir: string, bundled: string): boolean {`,
  `  const { dir } = toolPaths(installDir, "linux");`,
  `  const manifest = (from: string): string | undefined => {`,
  `    try { return readFileSync(path.join(from, "payload.json"), "utf8"); } catch { return undefined; }`,
  `  };`,
  `  const wanted = manifest(bundled);`,
  `  if (wanted === undefined || wanted === manifest(dir)) return false;`,
  "  const next = `${dir}.next-${process.pid}`, old = `${dir}.old-${process.pid}`;",
  `  rmSync(next, { recursive: true, force: true });`,
  `  cpSync(bundled, next, { recursive: true });`,
  `  if (existsSync(dir)) renameSync(dir, old);`,
  `  renameSync(next, dir);`,
  `  rmSync(old, { recursive: true, force: true });`,
  `  return true;`,
  `}`,
);

const BUILT_BY_A_HANDED_IN_CALL = source(
  `import { existsSync, renameSync, rmSync } from "node:fs";`,
  `export async function builtFromMain(options: FollowMainOptions, builds: string, head: string) {`,
  `  const dir = path.join(builds, head);`,
  `  const script = path.join(dir, "storytree-hook.mjs");`,
  `  if (!existsSync(script)) {`,
  "    const building = `${dir}.building-${process.pid}`;",
  `    try {`,
  `      await (options.build ?? buildBins)(building);`,
  `      renameSync(building, dir);`,
  `    } catch (error) {`,
  `      if (!existsSync(script)) throw error;`,
  `    } finally {`,
  `      rmSync(building, { recursive: true, force: true });`,
  `    }`,
  `    prune(builds, head);`,
  `  }`,
  `  return { node: process.execPath, script };`,
  `}`,
);

const REPEATED_PATH_JOIN = source(
  `import { mkdirSync, renameSync, writeFileSync } from "node:fs";`,
  `export function enqueue(home: string, name: string, text: string): void {`,
  `  const folder = queueFolder(home);`,
  `  mkdirSync(folder, { recursive: true });`,
  "  writeFileSync(path.join(folder, `${name}.part`), `${text}\\n`);",
  "  renameSync(path.join(folder, `${name}.part`), path.join(folder, `${name}.jsonl`));",
  `}`,
);

const REPEATED_TEMPLATE = source(
  `import { mkdirSync, renameSync, writeFileSync } from "node:fs";`,
  `export function learn(home: string, learned: Learned): void {`,
  `  try {`,
  `    const file = path.join(home, LEARNED_FILE);`,
  `    mkdirSync(home, { recursive: true });`,
  "    writeFileSync(`${file}.${process.pid}.part`, JSON.stringify(learned));",
  "    renameSync(`${file}.${process.pid}.part`, file);",
  `  } catch {`,
  `  }`,
  `}`,
);

const VALUE_FROM_A_WRITING_CALL = source(
  `import { renameSync, rmSync } from "node:fs";`,
  `export function publishConnection(dataDir: string, handoff: Handoff): void {`,
  `  const dir = privateDir(dataDir);`,
  `  const scratch = writePrivate(dir, JSON.stringify(handoff));`,
  `  try {`,
  `    renameSync(scratch, path.join(dir, "connection.json"));`,
  `  } finally {`,
  `    rmSync(scratch, { force: true });`,
  `  }`,
  `}`,
);

const WRITE_STREAM = source(
  `import { createWriteStream } from "node:fs";`,
  `import { mkdir, rename, stat } from "node:fs/promises";`,
  `async function downloadMissing(folder: string): Promise<void> {`,
  `  for (const file of Object.keys(MODEL_FILES)) {`,
  `    const at = path.join(folder, file);`,
  `    if (await stat(at).then(() => true, () => false)) continue;`,
  `    const response = await fetch(urlOf(file));`,
  `    await mkdir(path.dirname(at), { recursive: true });`,
  "    await pipe(Readable.fromWeb(response.body), createWriteStream(`${at}.part`));",
  "    await rename(`${at}.part`, at);",
  `  }`,
  `}`,
);

const FILE_HANDLE = source(
  `import { mkdir, open, rename, rm } from "node:fs/promises";`,
  `export async function writeRecord(file: string, value: unknown): Promise<void> {`,
  `  const dir = path.dirname(file);`,
  `  await mkdir(dir, { recursive: true, mode: 0o700 });`,
  "  const temporary = `${file}.${randomUUID()}.tmp`;",
  `  try {`,
  `    const handle = await open(temporary, 'wx', 0o600);`,
  "    try { await handle.writeFile(`${JSON.stringify(value)}\\n`); await handle.sync(); }",
  `    finally { await handle.close(); }`,
  `    await rename(temporary, file);`,
  `  } finally { await rm(temporary, { force: true }).catch(() => {}); }`,
  `}`,
);

const INSIDE_AN_ARROW = source(
  `import { chmodSync, renameSync, rmSync, writeFileSync } from "node:fs";`,
  `function update(file: string, change: (entries: Entries) => Entries): void {`,
  "  withLock(`${file}.lock`, () => {",
  `    const next = change(read(file));`,
  "    const temporary = `${file}.${process.pid}.tmp`;",
  "    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\\n`, { mode: 0o600 });",
  `    chmodSync(temporary, 0o600);`,
  `    try {`,
  `      retrying(() => renameSync(temporary, file));`,
  `    } catch (error) {`,
  `      rmSync(temporary, { force: true });`,
  `      throw error;`,
  `    }`,
  `  });`,
  `}`,
);

const DEFAULT_IMPORT = source(
  `import fs from "node:fs";`,
  `export function keep(temp: string, file: string, text: string): void {`,
  `  fs.writeFileSync(temp, text);`,
  `  fs.renameSync(temp, file);`,
  `}`,
);

const NAMESPACE_PROMISES = source(
  `import * as fs from "node:fs";`,
  `export async function keep(temp: string, file: string, text: string): Promise<void> {`,
  `  await fs.promises.writeFile(temp, text);`,
  `  await fs.promises.rename(temp, file);`,
  `}`,
);

const RENAMED_IMPORT = source(
  `import { renameSync as replace, writeFileSync } from "node:fs";`,
  `export function keep(temp: string, file: string, text: string): void {`,
  `  writeFileSync(temp, text);`,
  `  replace(temp, file);`,
  `}`,
);

const LOG_ROTATION = source(
  `import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";`,
  `export function noteHookFailure(home: string, failure: HookFailure): void {`,
  `  try {`,
  `    const file = hookFailuresFile(home);`,
  `    mkdirSync(home, { recursive: true });`,
  `    try {`,
  "      if (statSync(file).size >= MAX_BYTES) renameSync(file, `${file}.old`);",
  `    } catch {`,
  `    }`,
  "    appendFileSync(file, `${JSON.stringify(failure)}\\n`);",
  `  } catch {`,
  `  }`,
  `}`,
);

const REAPER = source(
  `import { mkdirSync, renameSync } from "node:fs";`,
  `async function sweepLeftovers(context: MergeContext, folders: readonly string[], pass: Pass): Promise<Worktree[]> {`,
  `  const inUse = foldersInUse();`,
  `  const since = Date.now() - pass.idleMs;`,
  `  const idle = folders.filter((folder) => !inUse.some((cwd) => inside(folder, cwd)) && changedAt(folder) < since);`,
  `  const written = await context.log.lines(context.project, { within: idle });`,
  `  const swept: Worktree[] = [];`,
  `  for (const folder of idle) {`,
  `    if (written.some((line) => line.folder !== undefined && inside(folder, line.folder))) continue;`,
  `    try {`,
  `      if (holdsUnknownContent(folder, pass.checkout, pass.gitDir)) continue;`,
  `      mkdirSync(pass.trash, { recursive: true });`,
  "      renameSync(folder, path.join(pass.trash, `${path.basename(folder)}-${Date.now()}`));",
  `      swept.push({ folder: path.resolve(folder), locked: false });`,
  `    } catch {`,
  `    }`,
  `  }`,
  `  return swept;`,
  `}`,
  `async function renameReleased(folder: string, trash: string, until: number): Promise<void> {`,
  `  for (;;) {`,
  `    try {`,
  "      renameSync(folder, path.join(trash, `${path.basename(folder)}-${Date.now()}`));",
  `      return;`,
  `    } catch (error) {`,
  `      if (Date.now() > until) throw error;`,
  `      await new Promise((resolve) => setTimeout(resolve, 50));`,
  `    }`,
  `  }`,
  `}`,
);

const UNREADABLE_SET_ASIDE = source(
  `import { readFileSync, renameSync, rmSync } from "node:fs";`,
  `export function drain(folder: string, names: readonly string[]): void {`,
  `  for (const name of names) {`,
  `    const file = path.join(folder, name);`,
  `    try {`,
  `      send(readFileSync(file, "utf8"));`,
  `      rmSync(file, { force: true });`,
  `    } catch {`,
  "      renameSync(file, `${file}.unreadable`);",
  `    }`,
  `  }`,
  `}`,
);

const ONLY_READ_CHECKED_OR_REMOVED = source(
  `import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";`,
  `import { readFile, rename, rm, stat } from "node:fs/promises";`,
  `export function retire(file: string, folder: string, aside: string): void {`,
  `  if (!existsSync(file) || statSync(file).size === 0 || lstatSync(file).isSymbolicLink()) return;`,
  `  JSON.parse(readFileSync(file, "utf8"));`,
  `  readdirSync(folder);`,
  `  rmSync(folder, { recursive: true, force: true });`,
  `  renameSync(file, aside);`,
  `  renameSync(folder, aside);`,
  `}`,
  `export async function retireLater(file: string, aside: string): Promise<void> {`,
  `  await stat(file);`,
  `  await readFile(file, "utf8");`,
  `  await rm(file, { force: true });`,
  `  await rename(file, aside);`,
  `}`,
);

const ANOTHER_PATH_WRITTEN = source(
  `import { renameSync, writeFileSync } from "node:fs";`,
  `export function rotate(folder: string, name: string, file: string, text: string): void {`,
  "  writeFileSync(path.join(folder, `${name}.part`), text);",
  "  renameSync(path.join(folder, `${name}.jsonl`), path.join(folder, `${name}.sent`));",
  "  writeFileSync(`${file}.part`, text);",
  "  renameSync(`${file}.old`, `${file}.older`);",
  `}`,
);

const WRITTEN_IN_ANOTHER_FUNCTION = source(
  `import { renameSync, writeFileSync } from "node:fs";`,
  `function stage(temp: string, text: string): void {`,
  `  writeFileSync(temp, text);`,
  `}`,
  `function publish(temp: string, file: string): void {`,
  `  renameSync(temp, file);`,
  `}`,
);

const HANDED_IN_RENAME = source(
  `import { cpSync, renameSync, writeFileSync } from "node:fs";`,
  `import { rename } from "./records.js";`,
  `async function place(bundled: string, next: string, dir: string, { rename: move = renameSync }: Moving = {}): Promise<void> {`,
  `  cpSync(bundled, next, { recursive: true });`,
  `  move(next, dir);`,
  `}`,
  `function keep(temp: string, file: string, text: string, options: Options, repository: Repository): void {`,
  `  writeFileSync(temp, text);`,
  `  options.rename(temp, file);`,
  `  repository.rename(temp, file);`,
  `}`,
  `async function relabel(temp: string, file: string, text: string): Promise<void> {`,
  `  writeFileSync(temp, text);`,
  `  await rename(temp, file);`,
  `}`,
);

const THROUGH_THE_HELPER = source(
  `import { writeFileSync } from "node:fs";`,
  `import { writeFile } from "node:fs/promises";`,
  `import { renameIntoPlace, renameIntoPlaceSync } from "@storytree/file-replacement";`,
  `export function keep(temp: string, file: string, text: string): void {`,
  `  writeFileSync(temp, text);`,
  `  renameIntoPlaceSync(temp, file);`,
  `}`,
  `export async function keepLater(temp: string, file: string, text: string): Promise<void> {`,
  `  await writeFile(temp, text);`,
  `  await renameIntoPlace(temp, file);`,
  `}`,
);

const CASES = [
  refused("writeFileSync then renameSync", WRITE_THEN_RENAME, "renameSync(temp, file)"),
  refused("writeFile then rename from node:fs/promises", PROMISED_WRITE_THEN_RENAME, "await rename(writing, file)"),
  refused("stageTools before PR 2056: a copied folder renamed into place, the old one moved aside", STAGE_TOOLS, "renameSync(next, dir)"),
  refused("refreshTools: a copied folder renamed into place, the old one moved aside", REFRESH_TOOLS, "  renameSync(next, dir);"),
  refused("a folder built by a call handed in", BUILT_BY_A_HANDED_IN_CALL, "renameSync(building, dir)"),
  refused("the source a repeated path.join", REPEATED_PATH_JOIN, "renameSync(path.join"),
  refused("the source a repeated template literal", REPEATED_TEMPLATE, "renameSync(`"),
  refused("the source given its value by a writing call", VALUE_FROM_A_WRITING_CALL, "renameSync(scratch,"),
  refused("createWriteStream", WRITE_STREAM, "await rename("),
  refused("a file handle opened wx", FILE_HANDLE, "await rename(temporary, file)"),
  refused("the rename inside an arrow passed to another call", INSIDE_AN_ARROW, "renameSync(temporary, file)"),
  refused("a default import", DEFAULT_IMPORT, "fs.renameSync(temp, file)"),
  refused("a namespace import's promises.rename", NAMESPACE_PROMISES, "fs.promises.rename(temp, file)"),
  refused("a renamed import", RENAMED_IMPORT, "replace(temp, file)"),
  { name: "a .mjs source file", code: WRITE_THEN_RENAME.replace("home: string, machine: string, trunks: readonly string[]): void", "home, machine, trunks)"), file: "apps/x/src/hold-run.mjs", at: ["renameSync(temp, file)"] },
  { name: "arc-surface outside question prep", code: WRITE_THEN_RENAME, file: "packages/arc-surface/src/case.ts", at: ["renameSync(temp, file)"] },
  passes("log rotation, the file appended to afterwards", LOG_ROTATION),
  passes("the worktree reaper's moves to the trash", REAPER),
  passes("an unreadable file set aside", UNREADABLE_SET_ASIDE),
  passes("a source only read, checked or removed", ONLY_READ_CHECKED_OR_REMOVED),
  passes("another path written", ANOTHER_PATH_WRITTEN),
  passes("a path written in another function", WRITTEN_IN_ANOTHER_FUNCTION),
  passes("a rename that is not node:fs's", HANDED_IN_RENAME),
  passes("renameIntoPlace and renameIntoPlaceSync", THROUGH_THE_HELPER),
  passes("a test file", WRITE_THEN_RENAME, "packages/x/src/case.test.ts"),
  passes("agent-pool", WRITE_THEN_RENAME, "packages/agent-pool/src/case.ts"),
  passes("question prep", WRITE_THEN_RENAME, "packages/arc-surface/src/question-prep/case.ts"),
];

function lineOf(code, text) {
  const found = code.split("\n").flatMap((line, index) => (line.includes(text) ? [index + 1] : []));
  assert.equal(found.length, 1, `the fixture names one line holding ${text}: ${code}`);
  return found[0];
}

test("8.68 · storytree/no-single-try-rename reports, at the rename's line, a node:fs or node:fs/promises rename of a source the function has just written or built, naming escape_531fb4bfe510 and @storytree/file-replacement, and passes a move aside, a source only read, checked or removed, another path or function's write, a rename that is not node:fs's, the shared helper, a test file, agent-pool and question prep", () => {
  const results = oxlint.ruleHits(CASES.map(({ code, file }) => ({ file, text: code })));
  assert.equal(results.length, CASES.length);
  const hits = results.map((all) => all.filter(({ rule }) => rule === RULE));
  assert.deepEqual(
    CASES.map(({ name }, index) => ({ name, lines: hits[index].map(({ line }) => line).toSorted((a, b) => a - b) })),
    CASES.map(({ name, code, at }) => ({ name, lines: at.map((text) => lineOf(code, text)) })),
  );
  for (const { message } of hits.flat()) {
    assert.match(message, /escape_531fb4bfe510/);
    assert.match(message, /@storytree\/file-replacement/);
  }
});
