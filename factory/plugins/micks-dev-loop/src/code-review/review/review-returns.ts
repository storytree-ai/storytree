import { isDeepStrictEqual } from "node:util";

import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";

import type { Slice } from "../checks/checks.js";
import { trialParts } from "../graduation/graduation.js";
import type { Agent, HitRow } from "../ledger/ledger.js";
import type { Mark } from "./loop.js";
import type { Brief, ReviewReturn } from "./review-types.js";

export const COVERING_TEST = "covering-test";

export const RED_RUN = "red-run";

export const OUT_OF_KIND = "out-of-kind";

export const OUT_OF_KIND_CHECK = {
  id: OUT_OF_KIND,
  title: "Out of kind",
  question: "Does any file in this slice do the other kind's work: production logic in a testing/ helper or fixture, or a test-only fake kept among the production sources? Name the file, the line and the agent it goes to, \"to\": \"builder\" for code to move into production, \"test-writer\" for test code to move into the tests.",
} as const;

export const UNNAMED_DEFECT_CHECK = {
  id: "unnamed-defect",
  title: "Unnamed defect",
  question: "Did you see a defect in this slice that no other check in this brief names: a failure you can state? Name the file, the line and, in \"fails\", the input or state that makes the code fail. Something you would only prefer done otherwise is no hit.",
} as const;

export function hitWords({ found, fails }: { readonly found: string; readonly fails?: string }): string {
  return named(fails) ? `${found}; fails on: ${fails}` : found;
}

export function rulesCheck(rules: NonNullable<Brief["rules"]>, slice: Brief["slice"]): Brief["checks"][number][] {
  if (rules.arc === undefined && rules.increment === undefined) return [];
  const [judged, place] = slice === "plan"
    ? ["plan", "name the part of the plan that breaks it"]
    : ["change", "cite the changed line that breaks it (for something missing, the changed line nearest to where it belongs)"];
  return [{ id: "rules", title: "Rules kept", question: `Does the ${judged} break a rule printed as the arc's or the increment's under Rules? Quote the rule in what was found, and ${place}. A rule the increment leaves out is no breach.` }];
}

export const PLAN_PARTS = ["body", "contracts", "capabilities", "rules", "waits", "done"] as const;

export const PLAN_CHECKS = [
  { id: "plan-contracts", title: "Contracts named", question: "Does the plan name the contracts it makes true, each by its number and title, and say what each one changes? Name the part, \"contracts\", when it names none, or one the change does not bear on." },
  { id: "plan-done", title: "Done is checkable", question: "Does the plan say when it is done in terms an agent can check: a test that passes, a command that prints, a picture of a surface? Name the part, \"done\", when its Done names nothing an agent can run or look at." },
  { id: "plan-capabilities", title: "Capabilities crossed", question: "Is the capabilities list the capabilities its contracts' paths cross (ADR-1208), no more and no fewer, or a none-needed reason given when it names none? Name the part, \"capabilities\", when it is not." },
  { id: "plan-decisions", title: "Accepted decisions kept", question: "Does the plan contradict an accepted decision it cites or one its change falls under, or restate one the library already settles? Name the part of the plan that does." },
  { id: "plan-surface", title: "Surface named", question: "Can the change be verified by looking at a frontend surface (the desktop app, the map or its panels, or the website), and does the plan then name that surface and how it is checked by looking? Name the part, \"done\" or \"body\", when it leaves a visible change with no surface named." },
  { id: "plan-rules-waits", title: "Rules and waits fit the work", question: "Do the plan's rules and left-out rules bind the work as it needs, and do its waits name what it must wait on before it can build (an earlier increment, a capability's claim, the owner) and nothing it does not depend on? A step that has already landed needs no wait, and the brief lists the waits that landed. Name the part, \"rules\" or \"waits\", that does not." },
  { id: "plan-architecture", title: "Architecture placed", question: "For each function or job the plan adds or changes, does it say where it goes: its story node, its package and its capability, one package per story, never another story's code in the Desktop app or the command line (ADR-0649 D1)? Does it rebuild a job a listed pair or the node already does? Name the part, \"body\", for each function or job left unplaced; a plan too thin to judge that is itself a hit." },
] as const;

const AGENTS: readonly Agent[] = ["builder", "test-writer"];

export const PLAN_PACKAGE = "plan";

export const LIBRARY_PACKAGE = "library";

export const READING_PACKAGE = "reading";

export function hitPackage(brief: Brief, file: string): string {
  if ((brief.plan ?? []).some(({ record }) => record === file)) return PLAN_PACKAGE;
  if ((brief.readings ?? []).includes(file)) return READING_PACKAGE;
  return (brief.records ?? []).some(({ record }) => record === file) ? LIBRARY_PACKAGE : packageOf(file);
}

const IN_PACKAGE = new RegExp(`^(?:${[...WORKSPACE_ROOTS, "plugins"].join("|")})/([^/]+)/`);

export function packageOf(file: string): string {
  const match = IN_PACKAGE.exec(file.replace(/\\/g, "/"));
  return match?.[1] ?? "root";
}

export function diffPackages(diff: string): string[] {
  return [...new Set(diffFiles(diff).map(packageOf))].sort();
}

export function diffFiles(diff: string): string[] {
  return [...diff.matchAll(/^diff --git a\/\S+ b\/(\S+)$/gm)].map((match) => match[1]!);
}

export async function slicer(slice: Slice): Promise<(diff: string) => string> {
  const { isTestCode } = await import("@storytree/session-management");
  return (diff) => {
    const end = diff.endsWith("\n") ? "\n" : "";
    let kept = slice === "code";
    const cut = diff.slice(0, diff.length - end.length).split("\n").filter((line) => {
      const header = /^diff --git a\/\S+ b\/(\S+)$/.exec(line);
      if (header !== null) kept = isTestCode(header[1]!) === (slice === "test");
      return kept;
    }).join("\n");
    return cut === "" ? "" : cut + end;
  };
}

export function coverage(brief: Brief, review: ReviewReturn): { check: string; hits: { package: string; file: string; line: number; found: string }[] }[] {
  const touched = (review.contracts ?? []).filter(({ touched }) => touched === true);
  if (touched.length === 0) return [];
  const titles = new Map(brief.contracts.map(({ id, title }) => [id, title]));
  return [{
    check: COVERING_TEST,
    hits: touched.filter(({ met, test }) => (brief.slice === "test" || met === true) && !named(test)).map(({ contract, at }) => ({
      package: hitPackage(brief, at!.file), file: at!.file, line: at!.line,
      found: `contract ${contract} (${titles.get(contract) ?? contract}): the change touches it and no test covers the changed behaviour; add one`,
    })),
  }];
}

export function sameWords(check: string, earlier: string | undefined, found: string | undefined): boolean {
  if (check === COVERING_TEST) return coveredContract(earlier) === coveredContract(found);
  return check === RED_RUN ? redTest(earlier) === redTest(found) : earlier === found;
}

export function sameFinding(check: string, earlier: { file: string; line: number; found?: string }, hit: { file: string; line: number; found?: string }): boolean {
  const contract = check === COVERING_TEST ? coveredContract(earlier.found) : undefined;
  return contract === undefined ? earlier.file === hit.file && earlier.line === hit.line : contract === coveredContract(hit.found);
}

function coveredContract(words: string | undefined): string | undefined {
  return /^contract (\S+) /.exec(words ?? "")?.[1];
}

export function handedHit(handed: ReadonlyMap<string, string>, hit: HitRow): boolean {
  const contract = hit.check === COVERING_TEST ? coveredContract(hit.found) : undefined;
  return contract !== undefined && handed.has(contract);
}

function redTest(found: string | undefined): string | undefined {
  const test = /^new test ([\s\S]*): no saved red run names it failing; /.exec(found ?? "")?.[1];
  return test?.replace(/ in the checkout [\s\S]*$/, "") ?? found;
}

export function outsideCheckouts(brief: Pick<Brief, "factory" | "also">): { folder: string; diff: string; mark?: Mark }[] {
  const factory = brief.factory?.folder !== undefined && brief.factory.diff !== undefined ? [{ folder: brief.factory.folder, diff: brief.factory.diff, ...(brief.factory.mark === undefined ? {} : { mark: brief.factory.mark }) }] : [];
  return [...factory, ...(brief.also ?? []).filter(({ folder }) => folder !== "")];
}

export function redRuns(brief: Brief): { check: string; hits: { package: string; file: string; line: number; found: string }[] }[] {
  if ((brief.reds ?? []).length === 0) return [];
  return [{
    check: RED_RUN,
    hits: brief.reds!.filter(({ red }) => !red).map(({ folder, file, line, test }) => ({
      package: hitPackage(brief, file), file, line,
      found: `new test ${test}${folder === undefined ? "" : ` in the checkout ${folder}`}: no saved red run names it failing; run it red against the code without the change, or say why it could not fail first`,
    })),
  }];
}

function named(test: string | undefined): boolean {
  return typeof test === "string" && test.trim() !== "";
}

export function sameAnswers(a: ReviewReturn, b: ReviewReturn): boolean {
  const { review: _a, evidence: _ea, ...restA } = a;
  const { review: _b, evidence: _eb, ...restB } = b;
  return isDeepStrictEqual(restA, restB);
}

export function repeats(review: ReviewReturn, hit: HitRow): boolean {
  return review.checks.some(({ check, hits = [] }) => check === hit.check && hits.some((one) => one.file === hit.file && one.line === hit.line && hitWords(one) === hit.found));
}

function answeredIn(problems: string[], what: string, wanted: readonly (string | number)[], given: readonly (string | number)[], required: boolean | ((id: string | number) => boolean) = true): void {
  for (const id of wanted) {
    const times = given.filter((one) => one === id).length;
    if (times === 0 && (typeof required === "function" ? required(id) : required)) problems.push(`${what} ${id} is in the brief and the return does not answer it`);
    if (times > 1) problems.push(`${what} ${id} is answered ${times} times`);
  }
  for (const id of new Set(given)) if (!wanted.includes(id)) problems.push(`${what} ${id} is not in the brief`);
}

function commonRefusals(brief: Brief, review: ReviewReturn): string[] {
  const problems: string[] = [];
  const plan = brief.slice === "plan";
  if (review.review !== brief.iteration) {
    problems.push(`${review.review === undefined ? "the return names no review" : `the return is for review ${review.review}`}, and the brief awaiting one is review ${brief.iteration}: write this review's return, with "review": ${brief.iteration}`);
  }
  answeredIn(problems, "check", brief.checks.map(({ id }) => id), (review.checks ?? []).map(({ check }) => check));
  answeredIn(problems, "rejected hit", brief.judge, (review.rejections ?? []).map(({ hit }) => hit));
  for (const { hit, accepted, why } of review.rejections ?? []) {
    if (accepted && (typeof why !== "string" || why.trim() === "")) problems.push(`rejection of hit ${hit} is accepted and the return does not say why: give "why", what in the ${plan ? "plan" : "diff or the contracts"} makes its reason hold`);
  }
  for (const { guardrail } of review.guardrails ?? []) {
    problems.push(plan
      ? `drive ${guardrail} is answered by the reviewer: the plan slice has no drives; leave "guardrails" out`
      : `drive ${guardrail} is answered by the reviewer: the reviewer drives none; leave "guardrails" out, a drive agent drives and judges them (ADR-1431 D1)`);
  }
  const listed = new Set((brief.guardrails ?? []).map(({ id }) => id));
  for (const { check, tripped, unverified, drives, hits = [] } of review.checks ?? []) {
    if (drives !== undefined) {
      const named: readonly string[] = Array.isArray(drives) ? drives : [];
      if (unverified === undefined) problems.push(`check ${check} gives "drives" and is not answered "unverified": only a check left unverified names drives`);
      if (named.length === 0) problems.push(`check ${check} gives "drives" naming no drive: name at least one drive the brief lists, or leave "drives" out`);
      for (const drive of named) if (!listed.has(drive)) problems.push(`check ${check} names ${drive} under "drives", which the brief does not list as a drive`);
    }
    if (unverified !== undefined) {
      if (typeof unverified !== "string" || unverified.trim() === "") problems.push(`check ${check} is answered unverified and does not say why it could not be run`);
      if (tripped !== undefined || hits.length > 0) problems.push(`check ${check} is answered unverified and also tripped or not, or with hits: a check that could not be run gives neither`);
      continue;
    }
    if (tripped === undefined) problems.push(`check ${check} is answered neither "tripped" nor "unverified"`);
    if (tripped && hits.length === 0) problems.push(`check ${check} is tripped and names no ${plan ? "part of the plan" : "file and line"}`);
    if (!tripped && hits.length > 0) problems.push(`check ${check} is not tripped and names hits`);
  }
  return problems;
}

function planRefusals(review: ReviewReturn): string[] {
  const problems: string[] = [];
  if ((review.contracts ?? []).length > 0) problems.push(`a plan return answers no contract: ${(review.contracts ?? []).map(({ contract }) => contract).join(", ")} ${(review.contracts ?? []).length === 1 ? "is" : "are"} answered; leave "contracts" empty, the contracts it lists are what the plan names`);
  for (const { check, hits = [] } of review.checks ?? []) {
    for (const { file, line, found, part, to } of hits) {
      if (!PLAN_PARTS.includes(part as never)) problems.push(`check ${check}'s hit names ${part === undefined ? "no part" : `the part "${part}"`} of the plan: give "part", one of ${PLAN_PARTS.join(", ")}`);
      if (file !== undefined || line !== undefined) problems.push(`check ${check}'s hit names ${file === undefined ? "" : `the file ${file}`}${file !== undefined && line !== undefined ? " and " : ""}${line === undefined ? "" : `the line ${line}`}: a plan hit names the part of the plan alone, with no file and no line`);
      if (to !== undefined && to !== "planner") problems.push(`check ${check}'s hit goes to ${to}: a plan hit goes to the planner, who answers it`);
      if (typeof found !== "string" || found.trim() === "") problems.push(`check ${check}'s hit on ${part ?? "the plan"} does not say what was found`);
    }
  }
  return problems;
}

export function refusals(brief: Brief, review: ReviewReturn): string[] {
  const problems = commonRefusals(brief, review);
  if (brief.slice === "plan") return [...problems, ...planRefusals(review)];
  const changed = new Set([
    ...(brief.files ?? brief.since?.files ?? diffFiles(brief.diff)),
    ...outsideCheckouts(brief).flatMap(({ diff }) => diffFiles(diff)),
  ]);
  const inChange = (file: string) => changed.has(file)
    || (brief.plan ?? []).some(({ record }) => record === file)
    || (brief.records ?? []).some(({ record }) => record === file)
    || (brief.readings ?? []).includes(file);
  const answered = (what: string, wanted: readonly (string | number)[], given: readonly (string | number)[], required: boolean | ((id: string | number) => boolean) = true): void => answeredIn(problems, what, wanted, given, required);
  answered("contract", brief.contracts.map(({ id }) => id), (review.contracts ?? []).map(({ contract }) => contract), (id) => (brief.answer === undefined ? brief.empty !== true : brief.answer.includes(String(id))));
  for (const { check, hits = [], named: places = [] } of review.checks ?? []) {
    for (const { file, line, found, part, to, fails } of hits) {
      if (check === UNNAMED_DEFECT_CHECK.id && !named(fails)) problems.push(`check ${check}'s hit at ${file}:${line} does not say how the code fails: give "fails", the input or state that makes it fail`);
      if (check === OUT_OF_KIND && !AGENTS.includes(to as Agent)) problems.push(`check ${check}'s hit at ${file}:${line} names ${to === undefined ? "no agent" : `"${to}"`} to go to: give "to", "builder" for code to move into production or "test-writer" for test code to move into the tests`);
      if (typeof file !== "string" || file.trim() === "") problems.push(`check ${check} has a hit with no file`);
      if (part !== undefined && !trialParts(brief.checks.find(({ id }) => id === check)).includes(part)) problems.push(`check ${check}'s hit at ${file}:${line} names the part "${part}", which is no part of it on trial`);
      if (!Number.isInteger(line) || (line ?? 0) < 1) problems.push(`check ${check}'s hit in ${file} has line ${line}: a line is a whole number from 1`);
      if (typeof found !== "string" || found.trim() === "") problems.push(`check ${check}'s hit at ${file}:${line} does not say what was found`);
      if (typeof file === "string" && !brief.packages.includes(hitPackage(brief, file))) problems.push(`check ${check}'s hit at ${file}:${line} is in package ${hitPackage(brief, file)}, which the diff does not touch`);
      if (typeof file === "string" && file.trim() !== "" && !inChange(file)) problems.push(`check ${check}'s hit at ${file}:${line} names a file no diff in the whole change touches`);
    }
    for (const { file, line, found } of places) {
      if (typeof file !== "string" || file.trim() === "") problems.push(`check ${check} names a place with no file`);
      if (!Number.isInteger(line) || line < 1) problems.push(`check ${check}'s named place in ${file} has line ${line}: a line is a whole number from 1`);
      if (typeof found !== "string" || found.trim() === "") problems.push(`check ${check}'s named place at ${file}:${line} does not say what it is`);
    }
  }
  const pending = new Set(brief.contracts.filter(({ pending }) => pending).map(({ id }) => id));
  const outside = brief.contracts.flatMap(({ id, plugin }) => (plugin === undefined || brief.factory?.plugins.includes(plugin) !== true ? [] : [[id, plugin] as const]));
  const unread = new Map(brief.factory?.unread === undefined ? [] : outside);
  const crossed = new Map(brief.factory?.crossed === undefined ? [] : outside);
  for (const { contract, met, why, touched, test, at } of review.contracts ?? []) {
    if (brief.slice === "test" && met !== undefined) problems.push(`contract ${contract} is answered met or not: whether it is met is the code slice's to say; the test slice says whether the change touches it ("touched") and names its covering test ("test") or the changed line none covers ("at")`);
    if (brief.slice === "code") {
      for (const [field, given] of [["touched", touched], ["test", test], ["at", at]] as const) {
        if (given !== undefined) problems.push(`contract ${contract} is answered "${field}": whether the change touches it, and the test or changed line covering it, are the test slice's to say; the code slice answers it met or not, and why not`);
      }
    }
    if (met && unread.has(contract)) problems.push(`contract ${contract} is answered met, and ${unread.get(contract)}'s change was not read: ${brief.factory!.unread}; answer it not met, saying so`);
    if (touched === true && crossed.has(contract)) problems.push(`contract ${contract} is answered touched, and ${crossed.get(contract)} is crossed only: ${brief.factory!.crossed}; answer it untouched, or ${brief.drill ? "name the drill's own checkout of the factory" : "put the plugin's change on a factory worktree on a branch carrying the increment's id"} and review again`);
    if (brief.slice !== "test" && !met && (why ?? "").trim() === "") problems.push(`contract ${contract} is not met and the return does not say why`);
    if (brief.slice === undefined && met && typeof touched !== "boolean") problems.push(`contract ${contract} is met and does not say whether the change touches it: give "touched": true or false`);
    if (brief.slice === "test" && typeof touched !== "boolean") problems.push(`contract ${contract} does not say whether the change touches it: give "touched": true or false`);
    if (touched === false && pending.has(contract)) problems.push(`contract ${contract} is reworded by this change, so the change touches it: answer "touched": true`);
    if (touched === true && (brief.slice === "test" || met) && !named(test)) {
      if (at === undefined) problems.push(`contract ${contract} is touched by the change and met, and names no covering test: give "test" (<file> › <title>), or "at" (the changed line's file and line) where no test covers it`);
      else if (typeof at.file !== "string" || at.file.trim() === "" || !Number.isInteger(at.line) || at.line < 1) problems.push(`contract ${contract}'s "at" needs a file and a line, a whole number from 1`);
      else if (!brief.packages.includes(hitPackage(brief, at.file))) problems.push(`contract ${contract}'s changed line ${at.file}:${at.line} is in package ${hitPackage(brief, at.file)}, which the diff does not touch`);
      else if (!inChange(at.file)) problems.push(`contract ${contract}'s changed line ${at.file}:${at.line} names a file no diff in the whole change touches`);
    }
  }
  return problems;
}
