import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { contractHealth } from "@storytree/contract-health";
import { connect, type Library, type Storytree } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import type { GitHub } from "../src/read-ci/read-ci.js";

const SHOP_CONTRACTS = ["1.1 · Your information page shows the form", "1.2 · Missing details show the error"];

export async function shopLibrary(t: { after(fn: () => Promise<void>): void }, titles: readonly string[] = SHOP_CONTRACTS): Promise<{ storytree: Storytree; project: string; library: Library; story: string; capability: string; contracts: string[] }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const story = await library.addStory({ title: "Check out" });
  const capability = await library.addCapability({ title: "1 · Checkout pages", story: story.id, proposed: false });
  const contracts = [];
  for (const title of titles) {
    const contract = await library.addContract({ title, capability: capability.id });
    await contractHealth(library).reportHealth(contract.id, "passing", { by: "an agent" });
    contracts.push(contract.id);
  }
  return { storytree, project, library, story: story.id, capability: capability.id, contracts };
}

export function projectFolder(t: { after(fn: () => void): void }, repository = "acme/shop"): { folder: string; commit: string } {
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(path.join(folder, "packages/check-out/src"), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out/src/checkout.test.js"), [
    `import { test } from "node:test";`,
    `test("1.1 your information page shows the form", () => {});`,
    `test("1.2 missing details show the error", () => {});`,
  ].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "checkout");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  return { folder, commit: git("rev-parse", "HEAD") };
}

type Outcome = "ok" | "not ok" | "skipped";

export type ShopRun = { id: number; first?: Outcome; second: Outcome; conclusion?: "success" | "failure"; createdAt?: Date; finishedAt?: Date };

const tapLine = (outcome: Outcome, number: number, name: string) => (outcome === "skipped" ? `ok ${number} - ${name} # SKIP` : `${outcome} ${number} - ${name}`);

const tap = (first: Outcome, second: Outcome) => [
  "2026-11-23T11:50:26.1100000Z TAP version 13",
  `2026-11-23T11:50:26.1300000Z ${tapLine(first, 1, "1.1 your information page shows the form")}`,
  `2026-11-23T11:50:26.1700000Z ${tapLine(second, 2, "1.2 missing details show the error")}`,
].join("\n");

function createdWithin(filter: string | null, created: string): boolean {
  if (filter === null) return true;
  const at = Date.parse(created);
  const from = (date: string) => (date === "*" ? -Infinity : Date.parse(date));
  const to = (date: string) => (date === "*" ? Infinity : Date.parse(date) + (date.length === 10 ? 86_399_999 : 0));
  const [first, last] = filter.split("..");
  if (last !== undefined) return at >= from(first!) && at <= to(last);
  const [, sign, date] = /^(<=|>=|<|>)(.+)$/.exec(filter) ?? [];
  if (sign === "<=") return at <= to(date!);
  if (sign === "<") return at < from(date!);
  if (sign === ">=") return at >= from(date!);
  if (sign === ">") return at > to(date!);
  throw new Error(`the fake GitHub does not read created=${filter}`);
}

export const notFound = (route: string) => Object.assign(new Error(`Command failed: gh api ${route}\ngh: Not Found (HTTP 404)\n`), { stderr: "gh: Not Found (HTTP 404)\n" });

export function shopGitHub(commit: string, { wired = true, finished = true, before = async () => {}, repository = "acme/shop" }: { wired?: boolean; finished?: boolean; before?: (route: string) => Promise<void>; repository?: string } = {}): GitHub & { asked: string[]; newest: ShopRun; older: ShopRun[] } {
  const asked: string[] = [];
  const newest: ShopRun = { id: 7, second: "ok" };
  const older: ShopRun[] = [];
  const built = new Date();
  const listed = (run: ShopRun) => {
    const done = run.finishedAt ?? built;
    return { id: run.id, workflow_id: 99, status: "completed", conclusion: run.conclusion ?? "success", event: "push", head_sha: commit, head_branch: "trunk", html_url: `https://github.com/${repository}/actions/runs/${run.id}`, created_at: (run.createdAt ?? done).toISOString(), updated_at: done.toISOString() };
  };
  const matching = (query: URLSearchParams) => {
    if (!finished || query.get("branch") !== "trunk" || query.get("event") !== "push") return [];
    const status = query.get("status");
    return [newest, ...older]
      .map(listed)
      .filter((run) => (status === null || status === "completed" || status === run.conclusion) && createdWithin(query.get("created"), run.created_at))
      .slice(0, Number(query.get("per_page") ?? 30));
  };
  return {
    asked,
    newest,
    older,
    async json(route) {
      asked.push(route);
      await before(route);
      const [where, query = ""] = route.split("?");
      const params = new URLSearchParams(query);
      if (where === `repos/${repository}`) return { default_branch: "trunk" };
      if (where === `repos/${repository}/actions/workflows/storytree.yml/runs`) {
        if (!wired) throw notFound(route);
        const runs = matching(params);
        return { total_count: runs.length, workflow_runs: runs };
      }
      if (where === `repos/${repository}/actions/runs`) return { workflow_runs: matching(params) };
      const run = [newest, ...older].find(({ id }) => where === `repos/${repository}/actions/runs/${id}/jobs`);
      if (run !== undefined) return { jobs: [{ id: run.id * 10, conclusion: run.conclusion ?? "success", name: "test (ubuntu-latest)" }] };
      throw new Error(`no such route: ${route}`);
    },
    async text(route) {
      asked.push(route);
      const run = [newest, ...older].find(({ id }) => route === `repos/${repository}/actions/jobs/${id * 10}/logs`);
      if (run !== undefined) return tap(run.first ?? "ok", run.second);
      throw new Error(`no such route: ${route}`);
    },
  };
}
