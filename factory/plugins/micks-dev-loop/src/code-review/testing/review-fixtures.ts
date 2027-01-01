import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Library, WriteOptions } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import type { Brief, ReviewReturn } from "../index.js";

export const DIFF = [
  "diff --git a/packages/forest-world/src/camera.test.ts b/packages/forest-world/src/camera.test.ts",
  "+  assert.equal(zoom(2), 2 * BASE);",
  "diff --git a/packages/library/src/a.ts b/packages/library/src/a.ts",
  "+export const a = 1;",
].join("\n");

export function savedBrief(text: string): string {
  const saved = /^Brief saved to (\S+)$/m.exec(text)?.[1];
  if (saved !== undefined) rmSync(saved, { force: true });
  return text.replace(/\n\nBrief saved to \S+\nReturn to \S+$/, "");
}

export async function plan(library: Library) {
  const story = await library.addStory({ title: "Visitor can sign up" });
  const named = await library.addCapability({ title: "1 · Email form", story: story.id });
  const other = await library.addCapability({ title: "2 · Password reset", story: story.id });
  const first = await library.addContract({ capability: named.id, title: "1.1 · A bad email is refused", description: "No @, no account." });
  const second = await library.addContract({ capability: named.id, title: "1.2 · A good email is kept" });
  await library.addContract({ capability: other.id, title: "2.1 · A reset link expires" });
  const arc = await workRecords(library).createArc({ title: "Launch sign-up", intent: "Ship sign-up", endState: "Visitors sign up", stories: [story.id] });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Email form", objective: "Build the email form", body: "SECRET BREAKDOWN of how to build it", capabilities: [named.id] });
  const principle = await library.writeKnowledge("principle", { title: "Test creation principles", description: "How a test earns its place.", statement: "A test fails if its behaviour is removed.", why: "A test that cannot fail protects nothing.", howToApply: "Delete the behaviour and watch the test fail." });
  const tautology = await library.writeKnowledge("check", { title: "Tautological expected value", description: "Expected values computed as the code computes them.", question: "Is any expected value computed the way the code computes it?", enforces: [principle.id] });
  const skips = await library.writeKnowledge("check", { title: "Silent skip", description: "Tests that skip without saying so.", question: "Does any test skip silently?", enforces: [principle.id] });
  const retired = await library.writeKnowledge("check", { title: "Retired check", description: "Gone.", question: "Gone?", enforces: [principle.id] });
  await library.retire(retired.id, "no longer asked");
  return { arc: arc.id, increment: increment.id, capability: named.id, contracts: [first.id, second.id], checks: [tautology.id, skips.id].sort() };
}

export function clean(checks: readonly string[], contracts: readonly string[], tripped: Record<string, { file: string; line: number; found: string }[]> = {}, review = 1): ReviewReturn {
  return {
    review,
    checks: checks.map((check) => ({ check, tripped: (tripped[check] ?? []).length > 0, hits: tripped[check] ?? [] })),
    contracts: contracts.map((contract) => ({ contract, met: true, touched: true, test: `${COVERING} › the contract's test` })),
  };
}

export async function codeCheck(library: Library): Promise<string> {
  const guardrail = await library.writeKnowledge("guardrail", { title: "No surface rebuilt by news", description: "A surface shows what it was asked for.", statement: "Never rebuild a surface on news it does not show.", rule: "Rebuild only on news the surface shows.", enforcedBy: "review", failureMode: "The panel flickers on every write." });
  return (await library.writeKnowledge("check", { title: "Surface rebuilt by news", description: "A surface rebuilt on news it does not show.", question: "Does any surface rebuild itself on news it does not show?", enforces: [guardrail.id] })).id;
}

export async function planDecision(library: Library): Promise<string> {
  const fixed: WriteOptions & { readonly id: string } = { id: "decision_181eb2645edf" };
  const { id } = await library.recordDecision({ status: "accepted", title: "Plans are read by their own reviewer", text: "D1. A claimed increment's plan is reviewed before its lane builds." }, fixed);
  if (id !== fixed.id) throw new Error(`the plan decision was stored as ${id}, not under ${fixed.id}`);
  return id;
}

export async function planCheck(library: Library): Promise<string> {
  const decision = await planDecision(library);
  const principle = await library.writeKnowledge("principle", { title: "A visible change names its surface", description: "A plan says where a change is seen.", statement: "A plan names the surface its change is seen on.", why: "A change seen nowhere cannot be checked.", howToApply: "Name the surface in the plan." });
  return (await library.writeKnowledge("check", { title: "Plan names its surface", description: "A plan whose change can be seen says where.", question: "Does the plan leave a visible change with no surface named?", enforces: [principle.id], links: [decision] })).id;
}

export interface PlanHit { part: string; found: string; to?: string; file?: string; line?: number }

export function planReturn(brief: Brief, tripped: Record<string, PlanHit[]> = {}): ReviewReturn {
  return {
    review: brief.iteration,
    checks: brief.checks.map(({ id }) => ({ check: id, tripped: (tripped[id] ?? []).length > 0, hits: tripped[id] ?? [] })) as never,
    contracts: [],
  };
}

export function sliceReturn(brief: Brief, tripped: Record<string, { file: string; line: number; found: string; to?: string; fails?: unknown }[]> = {}): ReviewReturn {
  return {
    review: brief.iteration,
    checks: brief.checks.map(({ id }) => ({ check: id, tripped: (tripped[id] ?? []).length > 0, hits: (tripped[id] ?? []) as never })),
    contracts: brief.contracts.map(({ id }) => (brief.slice === "test" ? { contract: id, touched: true, test: `${COVERING} › the contract's test` } : { contract: id, met: true })) as ReviewReturn["contracts"],
  };
}

export const COVERING = "packages/forest-world/src/camera.test.ts";

export function unverifying(review: ReviewReturn, whys: Readonly<Record<string, string>>): ReviewReturn {
  return { ...review, checks: review.checks.map((answer) => (answer.check in whys ? { check: answer.check, unverified: whys[answer.check] } : answer)) as never };
}

export function lineNaming(text: string, check: string, why: string): string {
  const line = text.split("\n").find((one) => one.includes(check) && one.includes(why));
  if (line === undefined) throw new Error(`no line names check ${check} with "${why}" in:\n${text}`);
  return line;
}

const FIXED_DATE = "2026-01-01T00:00:00Z";

export function branchCheckout(trunk?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "qa-review-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE } });
  git("init", "-q");
  mkdirSync(join(dir, "packages/library/src"), { recursive: true });
  writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", `refs/remotes/origin/${trunk ?? "main"}`, "HEAD");
  if (trunk !== undefined) git("symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${trunk}`);
  writeFileSync(join(dir, "packages/library/src/a.ts"), "export const a = 1;\nexport const b = 2;\n");
  git("commit", "-qam", "change");
  return dir;
}

export const LANE_FILE = "packages/library/src/a.ts";

export function cutNextLane(dir: string): () => void {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const first = git("rev-parse", "--abbrev-ref", "HEAD").trim();
  git("checkout", "-q", "-b", "mine", "origin/main");
  writeFileSync(join(dir, LANE_FILE), "export const a = 1;\nexport const c = 3;\n");
  git("commit", "-qam", "this lane's change");
  return () => { git("checkout", "-q", first); };
}

export async function drivenStory(library: Library, capability: string, drives: readonly string[]): Promise<string[]> {
  const { story } = (await library.get(capability))!.fields as { story: string };
  await library.editStory(story, { title: "Library", guardrails: drives.map((check) => ({ check, trigger: "change" as const })) });
  return drives.map((_, index) => `${story}#${index + 1}`);
}

export function drivenCheckout(): string {
  const dir = branchCheckout();
  writeFileSync(join(dir, "packages/library/src/capability.json"), JSON.stringify({ capability: "1 · Email form" }));
  return dir;
}

export function judged(guardrail: string, verdict: "passed" | "failed" | "inconclusive", ...pictures: string[]) {
  return { guardrail, verdict, ...(verdict === "passed" ? {} : { why: `the panel was judged ${verdict}` }), pictures, trace: "opened the panel" };
}

export function leftToDrives(review: ReviewReturn, left: Readonly<Record<string, { why: string; drives: readonly string[] }>>): ReviewReturn {
  return { ...review, checks: review.checks.map((answer) => (answer.check in left ? { check: answer.check, unverified: left[answer.check]!.why, drives: left[answer.check]!.drives } : answer)) as never };
}

export function commitLane(dir: string, name: string): void {
  writeFileSync(join(dir, LANE_FILE), `export const a = 1;\nexport const b = 2;\nexport const ${name} = 3;\n`);
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qam", name], { cwd: dir });
}
