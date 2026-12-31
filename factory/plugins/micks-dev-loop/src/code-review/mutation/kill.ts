import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Storytree } from "@storytree/library";

import { branchFiles } from "../review/review-git.js";
import { HIT_COLUMNS, hitRow, type HitRecord } from "../ledger/hit-rows.js";
import { ledgerDatabase, unsliced } from "../ledger/ledger.js";
import { BRIEF_BUDGET_MS, copyCheckout, fileBreaks, learnedKinds, mutable, MUTATION_SURVIVOR, runTests, sweepCopies, TestPostgres, unitOf, type Break, type KeptReport, type MutationReport, type Survivor, type TestRun } from "./mutation.js";
import { BROWSER_TEST } from "./reach.js";

type Pool = Awaited<ReturnType<typeof ledgerDatabase>>;

export interface KillRun {
  readonly hit: number | null;
  readonly change: string;
  readonly test: string;
  readonly file: string;
  readonly line: number;
  readonly what: string;
  readonly name?: string;
  readonly red: boolean;
  readonly failing: readonly string[];
  readonly messages: Readonly<Record<string, string>>;
  readonly at: string;
}

export interface SpecifiedBreak {
  readonly file: string;
  readonly from: string;
  readonly to: string;
}

interface Planting {
  readonly file: string;
  readonly text: string;
  readonly line: number;
  readonly at: number;
  readonly length: number;
  readonly replacement: string;
  readonly what: string;
  readonly units: readonly string[];
}

const outside = (relative: string): boolean => relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const SHELL_SCRIPT = /\.sh$/;
const SHELL_TEST = /\.(?:test|spec)\.sh$|(?:^|\/)testing\//;

function trackedWorkflowOrScript(file: string, checkout: string): boolean {
  if (!WORKFLOW_FILE.test(file) && !(SHELL_SCRIPT.test(file) && !SHELL_TEST.test(file))) return false;
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", `:(literal)${file}`], { cwd: checkout, stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function inChange(file: string, checkout: string): boolean {
  if (branchFiles(checkout).includes(file)) return true;
  return execFileSync("git", ["ls-files", "--others", "--exclude-standard", "--", `:(literal)${file}`], { cwd: checkout, encoding: "utf8", windowsHide: true }) !== "";
}

function rootedTest(test: string, checkout: string, defaultCheckout: boolean): string {
  if (path.isAbsolute(test)) {
    const relative = path.relative(checkout, test);
    if (outside(relative)) throw new Error(`Test file ${test} is outside the checkout ${checkout}.`);
    test = relative;
  }
  const named = path.posix.normalize(test.replaceAll("\\", "/"));
  if (defaultCheckout && !inChange(named, checkout)) throw new Error(`The change in the checkout ${checkout} does not hold the test file ${named}, so nothing was run or saved: pass --checkout <folder> naming the checkout that holds the change's tests. A test file the change leaves alone can be run by naming its checkout.`);
  return named;
}

function specified(subject: string, given: SpecifiedBreak, test: string, root: string, fallback: string | undefined, defaultCheckout: boolean): { checkout: string; test: string; planting: Planting } {
  const refuse = (why: string): Error => new Error(`${subject}'s break in ${given.file} is refused: ${why}.`);
  const rooted = path.isAbsolute(given.file) ? path.relative(root, given.file) : path.normalize(given.file);
  if (outside(rooted)) throw refuse(`${given.file} is outside the checkout ${root}`);
  const checkout = fallback !== undefined && !existsSync(path.join(root, rooted)) && existsSync(path.join(fallback, rooted)) ? fallback : root;
  const file = rooted.split(path.sep).join("/");
  test = rootedTest(test, checkout, defaultCheckout);
  let text: string;
  try {
    text = readFileSync(path.join(checkout, file), "utf8");
  } catch {
    throw refuse(`${file} is not a file of the checkout ${checkout}`);
  }
  if (!mutable(file) && !trackedWorkflowOrScript(file, checkout)) throw refuse(`${file} is not production code, a tracked workflow file (.github/workflows/*.yml or *.yaml) or a tracked shell script (*.sh, no test file or test support)`);
  if (path.normalize(test) === path.normalize(file)) throw refuse(`${file} is the test file run`);
  if (given.to === given.from) throw refuse("the text is put in unchanged");
  const at = text.indexOf(given.from);
  if (given.from === "" || at === -1) throw refuse(`its text is found nowhere in ${file}`);
  if (text.indexOf(given.from, at + 1) !== -1) throw refuse(`its text is found in more than one place in ${file}`);
  const unit = (one: string): string => unitOf(one) ?? one.split("/")[0]!;
  return {
    checkout,
    test,
    planting: { file, text, line: text.slice(0, at).split("\n").length, at, length: given.from.length, replacement: given.to, what: `\`${given.from}\` to \`${given.to}\``, units: [unit(file)] },
  };
}

async function survivorBreak(pool: Pool, project: string, hit: number, found: ReturnType<typeof hitRow>, change: string, test: string, root: string, fallback: string | undefined, defaultCheckout: boolean): Promise<{ checkout: string; test: string; planting: Planting }> {
  if (found.foundBy !== "mutation" || found.check !== MUTATION_SURVIVOR) throw new Error(`Hit ${hit} was not found by the mutation report as a survivor, so it has no break to plant: pass --file, --from and --to to name the break.`);
  const iteration = Number(found.review.slice(found.review.lastIndexOf("#") + 1));
  const { rows: [kept] } = await pool.query<{ report: KeptReport }>("SELECT report FROM quality_mutations WHERE project = $1 AND change = $2 AND iteration = $3", [project, change, iteration]);
  const matches = (report: MutationReport): Survivor | undefined => report.ran ? report.survivors.find((one) => one.file === found.file && one.line === found.line && one.source === found.source) : undefined;
  const own = kept === undefined ? undefined : matches(kept.report);
  const elsewhere = own !== undefined || kept === undefined ? undefined : (kept.report.outside ?? []).map(({ folder, report }) => ({ folder, survivor: matches(report) })).find(({ survivor }) => survivor !== undefined);
  const survivor = own ?? elsewhere?.survivor;
  if (survivor === undefined) throw new Error(`Hit ${hit}'s survivor is not in the mutation report kept with review ${found.review}.`);
  const checkout = elsewhere?.folder ?? (fallback !== undefined && !existsSync(path.join(root, survivor.file)) ? fallback : root);
  test = rootedTest(test, checkout, defaultCheckout);
  const fits = (file: string): { file: string; text: string; line: number; planted: Break } | undefined => {
    let text: string;
    try {
      text = readFileSync(path.join(checkout, file), "utf8");
    } catch {
      return undefined;
    }
    const lines = text.split("\n").map((one) => one.trim());
    const line = lines[survivor.line - 1] === survivor.source ? survivor.line : lines.indexOf(survivor.source) + 1;
    const planted = line === 0 ? undefined : fileBreaks(file, text, [line], [], learnedKinds()).find((one) => one.line === line && one.what === survivor.what);
    return planted === undefined ? undefined : { file, text, line, planted };
  };
  const moved = (): ReturnType<typeof fits> => {
    let changed: string[];
    try {
      changed = branchFiles(checkout);
    } catch {
      return undefined;
    }
    for (const file of changed) {
      const found = file === survivor.file ? undefined : fits(file);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const target = fits(survivor.file) ?? moved();
  if (target === undefined) throw new Error(`Hit ${hit}'s break, ${survivor.what}, fits no line of ${survivor.file} holding \`${survivor.source}\`; retry with the file's current text: quality kill ${hit} <test file> --file <path> --from <current text> --to <break>.`);
  const unit = (file: string): string => unitOf(file) ?? file.split("/")[0]!;
  const planting: Planting = { file: target.file, text: target.text, line: target.line, at: target.planted.at, length: target.planted.length, replacement: target.planted.replacement, what: survivor.what, units: [unit(survivor.file), unit(target.file)] };
  return { checkout, test, planting };
}

async function chosenBreak(pool: Pool, project: string, of: number | string, test: string, root: string, fallback: string | undefined, given: SpecifiedBreak | undefined, defaultCheckout: boolean): Promise<{ change: string; checkout: string; test: string; planting: Planting }> {
  if (typeof of === "string") {
    if (given === undefined) throw new Error(`${of} has no break of its own to plant: pass --file, --from and --to to name the break.`);
    return { change: of, ...specified(of, given, test, root, fallback, defaultCheckout) };
  }
  const { rows: [record] } = await pool.query<HitRecord>(`SELECT ${HIT_COLUMNS} FROM quality_hits WHERE project = $1 AND id = $2`, [project, of]);
  if (record === undefined) throw new Error(`No hit ${of} in the QA ledger of ${project}.`);
  const found = hitRow(record);
  const change = found.review.slice(0, found.review.lastIndexOf("#"));
  const chosen = given !== undefined
    ? specified(`Hit ${of}`, given, test, root, fallback, defaultCheckout)
    : await survivorBreak(pool, project, of, found, change, test, root, fallback, defaultCheckout);
  return { change: unsliced(found.change ?? change), ...chosen };
}

export async function killRun(server: Pick<Storytree, "ownDatabase">, project: string, of: number | string, test: string, root: string, options: { run?: TestRun; scratch?: string; fallback?: string; break?: SpecifiedBreak; defaultCheckout?: boolean; name?: string } = {}): Promise<KillRun> {
  if (BROWSER_TEST.test(test)) throw new Error(`${test} is a browser test: it runs on Playwright's runner, which \`quality kill\` does not start, so nothing was run or saved.`);
  const pool: Pool = await ledgerDatabase(server);
  const hit = typeof of === "number" ? of : null;
  const chosen = await chosenBreak(pool, project, of, test, root, options.fallback, options.break, options.defaultCheckout === true);
  const { change, checkout, planting } = chosen;
  const { name } = options;
  const only = name === undefined ? {} : { names: [name] };
  const what = name === undefined ? planting.what : `${planting.what}, only test "${name}"`;
  test = chosen.test;
  const scratch = options.scratch ?? tmpdir();
  TestPostgres.sweep(scratch);
  sweepCopies(scratch);
  const run = options.run ?? runTests;
  const unit = (file: string): string => unitOf(file) ?? file.split("/")[0]!;
  const copy = copyCheckout(checkout, new Set([...planting.units, unit(test)]), scratch);
  const postgres = new TestPostgres(options.run === undefined, scratch);
  let red: boolean;
  let failing: string[];
  let messages: Record<string, string>;
  try {
    const env = await postgres.env();
    const unbroken = await run(copy, [test], BRIEF_BUDGET_MS, env, only);
    const under = (entries: readonly string[] = []): string[] => entries.filter((one) => unbroken.tops?.[one] === name);
    const passing = name === undefined ? unbroken.passing : under(unbroken.failing).length > 0 ? [] : under(unbroken.passing);
    const none = (passing?.length ?? 0) === 0;
    if (none && unbroken.timedOut === true) throw unfinished(test, name);
    if (none && (name !== undefined || !unbroken.passed)) throw new Error(`No ${name === undefined ? "test" : `top-level test titled "${name}"`} in ${test} passes with nothing broken, so it cannot tell ${nameOf(hit, change)}'s break apart.`);
    writeFileSync(path.join(copy, planting.file), planting.text.slice(0, planting.at) + planting.replacement + planting.text.slice(planting.at + planting.length));
    const broken = await run(copy, [test], Math.max(20_000, 3 * unbroken.ms + 5_000), env, only);
    const hung = broken.timedOut === true && unbroken.timedOut !== true;
    if (passing === undefined || broken.passing === undefined) {
      red = hung || (unbroken.passed && !broken.passed);
      failing = broken.failing ?? [];
    } else {
      const still = new Set(broken.passing);
      failing = passing.filter((one) => !still.has(one));
      red = hung || failing.length > 0;
    }
    if (!red && name === undefined && unbroken.timedOut === true) throw unfinished(test, name);
    messages = Object.fromEntries(Object.entries(broken.messages ?? {}).filter(([name]) => failing.includes(name)));
  } finally {
    await postgres.stop();
    rmSync(copy, { recursive: true, force: true });
  }
  const { rows: [saved] } = await pool.query<{ at: Date }>(
    "INSERT INTO quality_kills (project, hit, change, test, red, failing, messages, file, line, what) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING at",
    [project, hit, change, test, red, JSON.stringify(failing), JSON.stringify(messages), planting.file, planting.line, what],
  );
  return { hit, change, test, file: planting.file, line: planting.line, what, ...(name === undefined ? {} : { name }), red, failing, messages, at: saved!.at.toISOString() };
}

function nameOf(hit: number | null, change: string): string {
  return hit === null ? change : `hit ${hit}`;
}

function unfinished(test: string, name: string | undefined): Error {
  const before = name === undefined ? ", and no test that passed before then was seen to fail with the break planted" : ` before the test "${name}" had passed`;
  const next = name === undefined ? " Name one test with --name <title>." : "";
  return new Error(`The run of ${test} did not finish: with nothing broken it met its ${BRIEF_BUDGET_MS / 60_000} minute limit${before}, so nothing was saved.${next}`);
}

function failingText(run: KillRun): string {
  return run.failing.map((name) => run.messages[name] === undefined ? name : `${name} (${run.messages[name]})`).join(", ");
}

export function killText(run: KillRun): string {
  return `Kill run of ${nameOf(run.hit, run.change)} (${run.what} at ${run.file}:${run.line}) with ${run.test}: ${run.red ? `red${run.failing.length === 0 ? "" : `, failing ${failingText(run)}`}` : `not red: ${run.name === undefined ? "every test that passed with nothing broken" : "the named test"} still passes with the break planted`}. Saved with the ${run.hit === null ? "increment" : "hit"} for the next test brief.`;
}

function killLine(run: KillRun): string {
  const only = /, (only test ".*")$/s.exec(run.what)?.[1];
  const planted = run.hit === null ? `${run.what.replace(/\s+/g, " ")} at ${run.file}:${run.line}  ` : only === undefined ? "" : `${only}  `;
  return `  ${nameOf(run.hit, run.change)}  ${run.test}  ${planted}${run.red ? `red${run.failing.length === 0 ? "" : `: ${failingText(run)}`}` : "not red"}`;
}

export async function killListing(server: Pick<Storytree, "ownDatabase">, project: string, change: string): Promise<string | undefined> {
  const kills = await latestKills(server, project, change);
  return kills.length === 0 ? undefined : ["Kill runs, the latest of each hit's and of each break planted with no hit, against one test file (`quality kill`):", ...kills.map(killLine)].join("\n");
}

async function latestKills(server: Pick<Storytree, "ownDatabase">, project: string, change: string): Promise<KillRun[]> {
  const pool: Pool = await ledgerDatabase(server);
  const apart = `CASE WHEN hit IS NULL THEN ARRAY[test, file, what] ELSE ARRAY[test || substring(what from ', only test ".*"$')] END`;
  const { rows } = await pool.query<{ hit: string | null; change: string; test: string; red: boolean; failing: string[]; messages: Record<string, string>; file: string; line: number; what: string; at: Date }>(
    `SELECT DISTINCT ON (hit, ${apart}) hit, change, test, red, failing, messages, file, line, what, at FROM quality_kills WHERE project = $1 AND change = $2 ORDER BY hit, ${apart}, id DESC`,
    [project, unsliced(change)],
  );
  return rows.map((row) => ({ ...row, hit: row.hit === null ? null : Number(row.hit), at: row.at.toISOString() }));
}
